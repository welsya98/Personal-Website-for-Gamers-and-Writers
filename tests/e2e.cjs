// 전체 흐름 시험: 새로 설치한 사이트를 로컬에 띄우고, 브라우저로 관리자·방문자 역할을 번갈아 가며 거의 모든 기능을 눌러 봄.
// 실행: tests 폴더에서 `npm run e2e` (site 폴더에서 `npm install` 을 먼저 해 두어야 함). 실패가 하나라도 있으면 종료 코드 1.
// 로컬 시험 서버에는 Cloudflare 의 실제 한도(D1 한 줄 2MB, CPU 10ms, 메모리 128MB 등)가 걸려 있지 않다는 점에 주의.
const { chromium, devices } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const SITE = path.join(__dirname, '..', 'site');
const FX = (name) => path.join(__dirname, 'fixtures', name);
const PORT = Number(process.env.E2E_PORT || 8799);
const B = `http://localhost:${PORT}`;
const PW = 'e2e-admin-pass-1';
const PW2 = 'e2e-admin-pass-2';
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'site-e2e-'));
process.on('exit', () => { try { fs.rmSync(STATE, { recursive: true, force: true }); } catch { /* 이미 없음 */ } }); // 실패·중단으로 끝나도 지움
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const pageErrors = [];
// 시험이 일부러 만드는 오류 응답(설치 전 500, 잘못된 업로드 400, 비공개 글 404 등)과
// 첫 페이지에 넣은 유튜브 플레이어가 스스로 남기는 권한 경고(Permissions policy violation)는 콘솔 오류로 세지 않음
const watch = (p, who) => {
  p.on('pageerror', (e) => pageErrors.push(`${who} ${p.url()} :: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_NAME|net::|fonts\.g|jsdelivr|Failed to load resource|Permissions policy violation/i.test(m.text())) pageErrors.push(`${who} console ${p.url()} :: ${m.text()}`); });
};
const text = async (p, sel) => (await p.locator(sel).first().innerText()).trim();
const d1 = (sql) => execFileSync('npx', ['wrangler', 'd1', 'execute', 'site', '--local', '--persist-to', STATE, '--json', '--command', sql], { cwd: SITE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

async function startServer() {
  // 지난 실행이 도중에 죽어 시험 서버가 남아 있으면, 그 서버(상태 폴더는 이미 지워짐)로 시험하게 되어 엉뚱하게 실패함 → 먼저 확인
  if (await fetch(B + '/robots.txt').then(() => true, () => false)) throw new Error(`${PORT} 포트에 이미 서버가 떠 있습니다. 남아 있는 시험 서버(wrangler dev)를 끄고 다시 실행하세요.`);
  const srv = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--persist-to', STATE, '--var', 'UPDATE_GITHUB_BASE:http://127.0.0.1:9'], { cwd: SITE, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  liveServer = srv; // (뜨지 못하고 끝나도 끄려고)
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 90; i++) {
    try { const r = await fetch(B + '/robots.txt'); if (r.status) return { srv, log: () => log }; } catch { /* 아직 안 뜸 */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('시험 서버가 뜨지 않았습니다:\n' + log);
}

let liveServer = null; // (도중에 오류로 끝나도 시험 서버를 끄려고)
(async () => {
  const server = await startServer();
  liveServer = server.srv;
  const b = await chromium.launch();
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';
  const adminCtx = await b.newContext({ viewport: { width: 1300, height: 900 }, userAgent: UA });
  const visCtx = await b.newContext({ viewport: { width: 1300, height: 900 }, userAgent: UA });
  const A = await adminCtx.newPage(); watch(A, 'admin');
  const V = await visCtx.newPage(); watch(V, 'visitor');

  // ---------- 1. 설치 ----------
  let r = await V.goto(B + '/');
  check('설치 전 첫 페이지는 설치 안내', r.status() === 500 && (await V.content()).includes('/install'));
  const adminHashSet = () => JSON.parse(d1("SELECT COUNT(*) AS n FROM settings WHERE k = 'admin_hash'"))[0].results[0].n === 1;
  r = await V.goto(B + '/install');
  check('설치 화면에는 방문자 새 글 알림 스크립트를 넣지 않음', r.status() === 200 && !(await V.content()).includes('/assets/newposts.js'));
  const installCache = r.headers()['cache-control'];
  // 설치 열쇠가 없으면(주소만 아는 사람) 관리자 비밀번호를 정하지 못함
  await V.evaluate(async (pw) => {
    const f = new FormData(); f.set('password', pw); f.set('password2', pw);
    await fetch('/install', { method: 'POST', body: f });
  }, 'intruder-pass-1');
  check('설치: 설치 열쇠 없이는 관리자 비밀번호를 정하지 못함', !adminHashSet());
  const KEY = '0123456789abcdef0123456789abcdef';
  d1(`INSERT OR REPLACE INTO settings (k, v) VALUES ('install_key', '${KEY}')`);
  const wrongCache = await V.evaluate(async (pw) => {
    const f = new FormData(); f.set('password', pw); f.set('password2', pw); f.set('key', 'fedcba9876543210fedcba9876543210');
    return (await fetch('/install', { method: 'POST', body: f })).headers.get('cache-control');
  }, 'intruder-pass-1');
  check('설치: 틀린 설치 열쇠로는 관리자 비밀번호를 정하지 못함', !adminHashSet());
  // 다시 그린 화면은 입력란에 열쇠를 담고 있음 → 브라우저 캐시에 남지 않게
  check('설치: /install 화면은 브라우저에 저장하지 않음 (처음 화면·다시 그린 화면 모두 no-store)', installCache === 'no-store' && wrongCache === 'no-store', `${installCache} / ${wrongCache}`);
  await V.goto(B + '/robots.txt'); // (같은 문서에서 # 만 바꾸면 새로 읽지 않음 → 설치 도우미처럼 다른 문서에서 넘어옴)
  await V.goto(B + '/install#' + KEY);
  check('설치: 주소 끝(#)의 설치 열쇠가 입력란에 채워지고 주소창에서는 지워짐',
    await V.inputValue('input[name=key]').catch(() => '') === KEY && !V.url().includes(KEY), V.url());
  await V.reload();
  check('설치: 새로고침해도(주소창에서 # 이 지워진 뒤) 설치 열쇠가 입력란에 남음', await V.inputValue('input[name=key]').catch(() => '') === KEY);
  // 남이 보낸 /install#아무값 링크: 형식(32자 16진수)이 다르면 맡겨 둔 열쇠를 덮어쓰지 않고 입력란에도 넣지 않음
  await V.goto(B + '/robots.txt');
  await V.goto(B + '/install#not-a-key');
  check('설치: 형식이 다른 # 값은 맡겨 둔 설치 열쇠를 덮어쓰지 않고 입력란에도 넣지 않음',
    await V.evaluate(() => localStorage.getItem('install-key')) === KEY && await V.inputValue('input[name=key]').catch(() => '') === KEY);
  { // 저장 공간이 막힌 브라우저(모든 쿠키 차단 등)에서도 올바른 #열쇠는 입력란에 채워짐
    const sc = await b.newContext({ userAgent: UA });
    await sc.addInitScript(() => { const no = () => { throw new Error('blocked'); }; Storage.prototype.setItem = no; Storage.prototype.getItem = no; });
    const S = await sc.newPage();
    await S.goto(B + '/install#' + KEY);
    check('설치: 저장 공간이 막혀도 올바른 # 열쇠는 입력란에 채워짐', await S.inputValue('input[name=key]').catch(() => '') === KEY);
    await sc.close();
  }
  await V.fill('input[name=password]', 'short'); await V.fill('input[name=password2]', 'short');
  await V.evaluate(() => document.querySelectorAll('input[minlength]').forEach((i) => i.removeAttribute('minlength')));
  await Promise.all([V.waitForNavigation(), V.click('button[type=submit]')]);
  check('설치: 8자 미만 거부', (await V.content()).includes('8자 이상'));
  await V.fill('input[name=password]', PW); await V.fill('input[name=password2]', PW + 'x');
  await Promise.all([V.waitForNavigation(), V.click('button[type=submit]')]);
  check('설치: 확인 불일치 거부', (await V.content()).includes('일치하지 않습니다'));
  await V.fill('input[name=password]', PW); await V.fill('input[name=password2]', PW);
  await Promise.all([V.waitForNavigation(), V.click('button[type=submit]')]);
  check('설치: 비밀번호 설정 완료', (await V.content()).includes('관리자 비밀번호를 설정했습니다'));
  check('설치: 비밀번호를 정하면 브라우저에 맡겨 둔 설치 열쇠도 지움', await V.evaluate(() => localStorage.getItem('install-key')) === null);
  check('설치: 쓴 설치 열쇠는 지워짐', JSON.parse(d1("SELECT COUNT(*) AS n FROM settings WHERE k = 'install_key'"))[0].results[0].n === 0);
  r = await V.goto(B + '/install');
  check('설치 후 /install 은 첫 페이지로', V.url() === B + '/');
  r = await V.goto(B + '/');
  check('설치 직후 첫 페이지 200', r.status() === 200);

  // ---------- 2. 로그인 ----------
  await A.goto(B + '/login');
  await A.fill('input[name=password]', 'wrong-password'); await Promise.all([A.waitForNavigation(), A.click('button[type=submit]')]);
  check('로그인: 틀린 비밀번호 안내(남은 횟수)', (await A.content()).includes('로그인 실패 4번 시'));
  await A.fill('input[name=password]', PW); await Promise.all([A.waitForNavigation(), A.click('button[type=submit]')]);
  check('로그인 성공 → 글쓰기·설정 아이콘', await A.locator('a[aria-label="글쓰기"]').count() === 1 && await A.locator('a[aria-label="설정"]').count() === 1);
  r = await V.goto(B + '/login?next=' + encodeURIComponent('//evil.example'));
  check('로그인 next 외부 주소 차단', (await V.inputValue('input[name=next]')) === '/');

  // ---------- 3. 설정 ----------
  await A.goto(B + '/settings');
  check('설정: 사이트 제목 칸은 비어 있음', (await A.inputValue('input[name=site_title]')) === '');
  // 저장이 실패해 화면을 다시 그려도 예전 주소(diary·game)는 그대로 → 고쳐서 다시 저장할 때 글이 엉뚱한 카테고리로 옮겨지지 않음
  await A.fill('input[name=site_title]', '   ');
  await Promise.all([A.waitForNavigation(), A.click('[data-save-actions] button[type=submit]')]);
  const keysAfterFail = await A.$$eval('.cat-row', (rs) => rs.map((r) => r.dataset.key));
  {
    await A.click('#tab-category');
    const nameBox = A.locator('.cat-row .cat-name').first();
    const orig = await nameBox.inputValue();
    await nameBox.fill('   ');
    check('카테고리 이름을 공백만 넣으면 저장 전에 막힘', !(await A.evaluate(() => document.getElementById('settings-form').checkValidity())));
    await nameBox.fill(orig);
  }
  check('설정 저장 실패 → 다시 그린 화면의 카테고리 주소는 원래대로', (await A.content()).includes('사이트 제목을 입력하세요') && JSON.stringify(keysAfterFail) === '["diary","game"]', keysAfterFail.join(','));
  await A.fill('input[name=site_title]', '시험 사이트');
  await A.fill('input[name=site_desc]', '자동 시험용 사이트');
  await A.click('#tab-category');
  await A.click('#cat-add'); await A.locator('.cat-row').last().locator('.cat-name').fill('연재 소설');
  await A.locator('.cat-row').last().locator('.cat-novel').check();
  await Promise.all([A.waitForNavigation(), A.click('[data-save-actions] button[type=submit]')]);
  check('설정 저장', (await A.content()).includes('저장했습니다'));
  const navNames = await A.$$eval('.gnb a', (as) => as.map((a) => a.childNodes[0].textContent.trim()));
  check('메뉴: 전체·일기·게임 기록·연재 소설', JSON.stringify(navNames) === JSON.stringify(['전체', '일기', '게임 기록', '연재 소설']), navNames.join(','));
  const cats = await A.$$eval('.gnb a', (as) => as.slice(1).map((a) => new URL(a.href).searchParams.get('cat')));
  const [DIARY, GAME, NOVEL] = cats;
  check('카테고리 주소는 코드형', cats.every((k) => /^c[0-9a-f]{8}$/.test(k)), cats.join(','));
  check('헤더 사이트 이름 반영', (await text(A, '.site-title')) === '시험 사이트');

  // ---------- 4. 글쓰기 (사진 업로드 포함) ----------
  const csrf = async () => A.evaluate(() => (document.querySelector('[data-csrf]') || {}).dataset?.csrf || (document.querySelector('input[name=csrf]') || {}).value);
  async function upload(file, type) {
    return A.evaluate(async ([b64, type, token]) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const fd = new FormData(); fd.append('file', new Blob([bin], { type }), 'x');
      const res = await fetch('/upload', { method: 'POST', headers: { 'X-CSRF-Token': token }, body: fd });
      return { status: res.status, j: await res.json() };
    }, [fs.readFileSync(file).toString('base64'), type, await csrf()]);
  }
  async function write(cat, fields, html) {
    await A.goto(B + '/write?cat=' + cat);
    await A.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
    await A.fill('input[name=title]', fields.title);
    for (const [k, v] of Object.entries(fields)) if (k !== 'title' && k !== 'private' && k !== 'nocopy') await A.fill(`[name=${k}]`, String(v));
    if (fields.private) await A.check('input[name=is_private]');
    if (fields.nocopy) await A.check('input[name=no_copy]');
    await A.evaluate((h) => tinymce.get('editor-area').setContent(h), html);
    await Promise.all([A.waitForNavigation(), A.click('.write-bar button[type=submit]')]);
    return Number(new URL(A.url()).searchParams.get('id'));
  }
  await A.goto(B + '/write');
  await A.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
  check('편집기 TinyMCE 6.8.4', (await A.evaluate(() => tinymce.majorVersion + '.' + tinymce.minorVersion)) === '6.8.4');
  const up = await upload(FX('gps.jpg'), 'image/jpeg');
  check('사진 업로드 (GPS 사진)', up.status === 200 && /^\/uploads\//.test(up.j.location), JSON.stringify(up.j));
  const bad = await upload(path.join(__dirname, 'package.json'), 'image/jpeg');
  check('사진 아닌 파일 거부', bad.status === 400, bad.j.error);
  // 아직 어느 글에도 쓰이지 않은 사진은 관리자만 볼 수 있음 (비공개 글을 쓰는 중일 수 있으므로)
  check('방문자: 아직 쓰이지 않은 사진은 404', (await V.request.get(B + up.j.location)).status() === 404);
  const served = await A.request.get(B + up.j.location);
  const servedBody = await served.body();
  check('업로드한 GPS 사진에서 위치 정보가 지워짐', servedBody.length > 0 && !Buffer.from(servedBody).equals(fs.readFileSync(FX('gps.jpg'))));
  check('업로드 사진 응답 헤더(nosniff·CSP sandbox)', served.headers()['x-content-type-options'] === 'nosniff' && /sandbox/.test(served.headers()['content-security-policy'] || ''));

  const gameId = await write(GAME, { title: '별의 잔향 엔딩 감상', game_title: '별의 잔향', platform: 'PC', playtime: '120시간' },
    `<p>마지막 보스 앞에서 몇 번을 쓰러졌는지 모르겠다.</p><p><img src="${up.j.location}" alt=""></p><p><span style="color:red">빨간 메모</span></p>`);
  check('게임 글 저장', gameId > 0);
  check('저장 뒤 주소 끝 #saved 표시는 감춤', !A.url().includes('#'), A.url());
  // 글을 쓰는 동안 로그인이 끊겨도(14일 지남·다른 기기에서 모두 로그아웃 등) 쓴 내용은 임시 저장본으로 남음
  {
    const dc = await b.newContext({ userAgent: UA }); const D = await dc.newPage();
    await D.goto(B + '/login'); await D.fill('input[name=password]', PW); await Promise.all([D.waitForNavigation(), D.click('button[type=submit]')]);
    await D.goto(B + '/write');
    await D.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
    await D.fill('input[name=title]', '끊긴 글');
    await D.evaluate(() => { const ed = tinymce.get('editor-area'); ed.setContent('<p>로그인이 끊긴 사이에 쓴 긴 글</p>'); ed.setDirty(true); });
    await dc.clearCookies(); // 로그인 끊김
    await Promise.all([D.waitForNavigation(), D.click('.write-bar button[type=submit]')]);
    check('로그인이 끊긴 채 저장 → 로그인 화면', new URL(D.url()).pathname === '/login');
    await D.fill('input[name=password]', PW); await Promise.all([D.waitForNavigation(), D.click('button[type=submit]')]);
    await D.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
    await D.waitForTimeout(300);
    check('다시 로그인하면 쓰던 글이 되살아남', new URL(D.url()).pathname === '/write' && (await D.evaluate(() => tinymce.get('editor-area').getContent())).includes('로그인이 끊긴 사이에 쓴 긴 글'));
    check('제목도 되살아나고 안내가 뜸', (await D.inputValue('input[name=title]')) === '끊긴 글' && (await D.locator('#write-form .notice').count()) === 1);
    await dc.close();
  }
  await A.goto(B + '/post?id=' + gameId);
  // 우클릭 금지 글: 방문자는 본문 드래그·우클릭·복사가 막히고, 관리자는 그대로
  {
    const ncId = await write(DIARY, { title: '우클릭 금지 시험', nocopy: true }, `<p>퍼 가지 마세요</p><p><img src="${up.j.location}" alt=""></p>`);
    await A.goto(B + '/write?id=' + ncId);
    check('글쓰기: 우클릭 금지 체크박스가 비공개 옆에 저장된 채로', await A.isChecked('input[name=no_copy]') && await A.evaluate(() => !!document.querySelector('input[name=no_copy]').closest('label').previousElementSibling.querySelector('input[name=is_private]')));
    await V.goto(B + '/post?id=' + ncId);
    const blocked = await V.evaluate(() => {
      const el = document.querySelector('.entry p');
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      return { prevented: ev.defaultPrevented, select: getComputedStyle(el).userSelect };
    });
    check('방문자: 우클릭 금지 글은 우클릭 막힘·글자 선택 안 됨', await V.locator('article[data-no-copy]').count() === 1 && blocked.prevented && blocked.select === 'none', JSON.stringify(blocked));
    // 사진을 크게 보는 창(글 밖에 붙음)에도 같은 막기
    await V.click('.entry img');
    const lbBlocked = await V.evaluate(() => {
      const box = document.querySelector('.lightbox');
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      box.querySelector('img').dispatchEvent(ev);
      return !!box && box.hasAttribute('data-no-copy') && ev.defaultPrevented;
    });
    check('방문자: 우클릭 금지 글의 사진 크게 보기 창도 우클릭 막힘', lbBlocked);
    const lbA11y = await V.evaluate(() => { const box = document.querySelector('.lightbox'); return [box.querySelector('img').alt === (document.querySelector('.entry img').alt || ''), box.querySelector('.lb-count').getAttribute('aria-live')]; });
    await V.keyboard.press('Escape');
    // 마우스로 연 뒤 닫으면 사진에 초점을 돌려주지 않음 → Space 를 눌러도 사진이 다시 열리지 않음(화면이 내려감)
    {
      const afterMouse = await V.evaluate(() => document.activeElement === document.querySelector('.entry img'));
      await V.keyboard.press(' ');
      const reopened = await V.evaluate(() => document.querySelector('.lightbox').classList.contains('open'));
      if (reopened) await V.keyboard.press('Escape');
      check('사진 크게 보기: 마우스로 열고 닫은 뒤 Space 로 다시 열리지 않음 / 큰 사진에 설명(alt)·쪽 번호 읽어 주기',
        !afterMouse && !reopened && lbA11y[0] && lbA11y[1] === 'polite', JSON.stringify([afterMouse, reopened, lbA11y]));
    }
    // 키보드로도 사진을 크게 볼 수 있음: Tab 으로 사진에 초점 → Enter 로 열기 → Esc 로 닫으면 그 사진으로 초점이 돌아옴
    {
      const kb = await V.evaluate(() => { const i = document.querySelector('.entry img'); return [i.tabIndex, i.getAttribute('role'), /사진 크게 보기$/.test(i.getAttribute('aria-label') || '')]; });
      await V.focus('.entry img');
      await V.keyboard.press('Enter');
      const opened = await V.evaluate(() => [document.querySelector('.lightbox').classList.contains('open'), document.activeElement.className]);
      await V.keyboard.press('Escape');
      const closedState = await V.evaluate(() => [document.querySelector('.lightbox').classList.contains('open'), document.activeElement === document.querySelector('.entry img')]);
      await V.keyboard.press(' ');
      const spaceOpen = await V.evaluate(() => document.querySelector('.lightbox').classList.contains('open'));
      await V.keyboard.press('Escape');
      check('키보드로 사진 크게 보기: 초점이 가고(Tab), Enter·Space 로 열리고, Esc 로 닫으면 그 사진으로 돌아옴',
        kb[0] === 0 && kb[1] === 'button' && kb[2] && opened[0] && opened[1] === 'lb-close' && !closedState[0] && closedState[1] && spaceOpen, JSON.stringify([kb, opened, closedState, spaceOpen]));
    }
    await V.goto(B + '/list?cat=' + DIARY);
    check('방문자: 우클릭 금지 글은 목록에 본문 요약이 나오지 않음', !(await V.content()).includes('퍼 가지 마세요'));
    await A.goto(B + '/post?id=' + ncId);
    check('관리자: 우클릭 금지 글도 그대로 (막지 않음)', await A.locator('[data-no-copy]').count() === 0);
    await V.goto(B + '/post?id=' + gameId);
    check('방문자: 우클릭 금지가 아닌 글은 그대로', await V.locator('[data-no-copy]').count() === 0);
    await A.goto(B + '/settings');
    const imgRows0 = d1(`SELECT COUNT(*) AS n FROM post_images WHERE post_id = ${ncId}`);
    await A.evaluate(async (id) => { const fd = new FormData(); fd.append('csrf', document.querySelector('input[name=csrf]').value); fd.append('id', id); await fetch('/delete', { method: 'POST', body: fd }); }, String(ncId));
    const imgRows1 = d1(`SELECT COUNT(*) AS n FROM post_images WHERE post_id = ${ncId}`);
    check('글 삭제 → 그 글의 사진 기록도 함께 지워짐', !/"n": 0/.test(imgRows0) && /"n": 0/.test(imgRows1));
    // 사진이 많은 글: 실제로 있을 수 있는 파일만 기록 (휴대폰용 _m 에서 _m_t 같은 없는 이름을 만들지 않음), 사진 수와 상관없이 글 저장과 한 묶음
    {
      const many = Array.from({ length: 40 }, (_, i) => { const k = `2026/12/07120000_m${String(i).padStart(4, '0')}`; return `<p><img src="/uploads/${k}.jpg" srcset="/uploads/${k}_m.webp 1280w, /uploads/${k}.jpg 2000w"></p>`; }).join('');
      const manyId = await write(DIARY, { title: '사진 많은 글' }, many);
      const rows = JSON.parse(d1(`SELECT key FROM post_images WHERE post_id = ${manyId}`))[0].results.map((x) => x.key);
      check('사진 40장 글: 사진 기록 = 원본·썸네일 2종·중간 크기 (장당 4줄, 없는 _m_t 없음)', rows.length === 160 && !rows.some((k) => /_m_t\./.test(k)), String(rows.length));
      await A.goto(B + '/settings');
      await A.evaluate(async (id) => { const fd = new FormData(); fd.append('csrf', document.querySelector('input[name=csrf]').value); fd.append('id', id); await fetch('/delete', { method: 'POST', body: fd }); }, String(manyId));
    }
    await A.goto(B + '/post?id=' + gameId);
  }
  check('게임 정보 카드', (await A.content()).includes('<dt>게임</dt>') && (await A.content()).includes('120시간'));
  const up2 = await upload(FX('clean.png'), 'image/png');
  const privId = await write(DIARY, { title: '비밀 일기', private: true }, `<p>아무도 모르는 이야기</p><p><img src="${up2.j.location}"></p>`);
  check('비공개 글 저장', privId > 0);
  r = await V.goto(B + '/post?id=' + privId);
  check('방문자: 비공개 글 404', r.status() === 404);
  const pimg = await V.request.get(B + up2.j.location);
  check('방문자: 비공개 글 사진 404', pimg.status() === 404);
  const pimgA = await A.request.get(B + up2.j.location);
  check('관리자: 비공개 글 사진 200', pimgA.status() === 200);

  // 일기 12개 (목록 쪽수 넘김 시험)
  for (let i = 1; i <= 11; i++) await write(DIARY, { title: `일기 ${i}번` }, `<p>평범한 하루 ${i}</p>`);

  // 소설
  const ep1 = await write(NOVEL, { title: '1화. 밤의 서가', series: '은빛 도서관' }, '<p>달빛이 창문을 넘어 서가 위로 쏟아졌다.</p><p>사서는 낡은 등불을 켰다.</p>');
  const ep2 = await write(NOVEL, { title: '2화. 이름 없는 책', series: '은빛 도서관' }, '<p>이름 없는 책 한 권이 문을 두드렸다.</p>');
  await A.goto(B + '/write?id=' + ep2);
  check('소설 화수 자동 증가 (2화)', (await A.inputValue('input[name=episode]')) === '2');

  // ---------- 5. 방문자 화면 ----------
  await V.goto(B + '/list');
  check('전체 목록 글 수 = 12 (게임 1 + 일기 11, 소설·비공개 제외)', (await text(V, '.list-head .count')) === '12');
  check('목록 쪽수 넘김', await V.locator('.paging a').count() >= 2);
  check('목록 날짜 2자리·Hit', /^\d{4}\. \d{2}\. \d{2}\.$/.test(await text(V, '.item-link .meta > span:first-child')) && /^Hit \d/.test(await text(V, '.item-link .meta > span:last-child')));
  await V.goto(B + '/?cat=' + NOVEL);
  check('소설 작품 목록', (await V.content()).includes('은빛 도서관'));
  await V.goto(B + '/?cat=' + NOVEL + '&series=' + encodeURIComponent('은빛 도서관'));
  check('소설 목차 2화', await V.locator('.nv-toc li').count() === 2);
  const hitBefore = await text(V, `.nv-toc a[data-ep="${ep1}"] .nv-ep-meta > span:last-child`);
  await V.goto(B + '/post?id=' + ep1);
  check('회차 읽기: 글자 수·Hit', /자$/.test(await text(V, '.date-hit > span:nth-child(2)')));
  await V.reload();
  await V.goto(B + '/?cat=' + NOVEL + '&series=' + encodeURIComponent('은빛 도서관'));
  const hitAfter = await text(V, `.nv-toc a[data-ep="${ep1}"] .nv-ep-meta > span:last-child`);
  check('조회수: 방문자 1회만 증가 (새로고침 무시)', hitBefore === 'Hit 0' && hitAfter === 'Hit 1', `${hitBefore} → ${hitAfter}`);
  check('이어서 읽기·읽던 곳 표시', await V.locator('[data-continue]:not([hidden])').count() === 1 && (await text(V, `.nv-toc a[data-ep="${ep1}"] .nv-m-last`)) === '읽던 곳');
  await A.goto(B + '/post?id=' + ep2); await A.goto(B + '/?cat=' + NOVEL + '&series=' + encodeURIComponent('은빛 도서관'));
  check('조회수: 관리자는 안 셈', (await text(A, `.nv-toc a[data-ep="${ep2}"] .nv-ep-meta > span:last-child`)) === 'Hit 0');
  // 화수가 비어 있는(NULL) 회차도 이전/다음 화 이동에 이어짐 (0화로 봄 — 목차와 같은 순서)
  d1(`UPDATE posts SET episode = NULL WHERE id = ${ep1}`);
  await A.goto(B + '/post?id=' + ep2);
  const prevHref = await A.getAttribute('a.nv-prev', 'href').catch(() => '');
  await A.goto(B + '/post?id=' + ep1);
  const nextHref = await A.getAttribute('a.nv-next', 'href').catch(() => '');
  check('화수 없는 회차도 이전·다음 화로 이어짐', prevHref === '/post?id=' + ep1 && nextHref === '/post?id=' + ep2, `${prevHref} | ${nextHref}`);
  d1(`UPDATE posts SET episode = 1 WHERE id = ${ep1}`);
  // 동시 수정 확인: 글 고치기 화면을 연 뒤 다른 곳에서 먼저 고쳐졌으면 덮어쓰지 않고 안내 + 쓴 내용 그대로
  {
    await A.goto(B + '/write?id=' + ep2);
    const base = await A.getAttribute('input[name=base_updated]', 'value');
    const tk = await A.getAttribute('#write-form input[name=csrf]', 'value');
    const form = { csrf: tk, category: NOVEL, title: '충돌 시험 제목', content: '<p>충돌 시험 본문</p>', series: '은빛 도서관', episode: '2', created_at: '' };
    const imgs0 = JSON.parse(d1(`SELECT key FROM post_images WHERE post_id = ${ep2} ORDER BY key`))[0].results.map((x) => x.key).join(',');
    const stale = await A.request.post(B + '/write?id=' + ep2, { form: { ...form, content: '<p>충돌 시험 본문</p><p><img src="/uploads/2026/12/07120000_conflict0.jpg"></p>', base_updated: '2000-01-01 00:00:00' }, maxRedirects: 0 });
    const staleHtml = await stale.text();
    const titleNow = JSON.parse(d1(`SELECT title FROM posts WHERE id = ${ep2}`))[0].results[0].title;
    const imgs1 = JSON.parse(d1(`SELECT key FROM post_images WHERE post_id = ${ep2} ORDER BY key`))[0].results.map((x) => x.key).join(',');
    check('동시 수정 확인: 다른 곳에서 먼저 고친 글은 덮어쓰지 않고 안내(쓴 내용은 화면에 남음)',
      stale.status() === 200 && staleHtml.includes('다른 곳에서 먼저 수정된 글입니다') && staleHtml.includes('충돌 시험 제목') && titleNow === '2화. 이름 없는 책' && !!base, `${stale.status()} ${titleNow}`);
    check('동시 수정 확인: 저장을 거절하면 사진 기록도 지금 글 그대로 (거절된 본문의 사진이 섞이지 않음)', imgs0 === imgs1 && !imgs1.includes('conflict0'), `${imgs0} | ${imgs1}`);
    const bad = await A.request.post(B + '/write?id=' + ep2, { form: { ...form, title: '', base_updated: '2000-01-01 00:00:00' }, maxRedirects: 0 });
    const badHtml = await bad.text();
    const nb = await A.request.post(B + '/write', { form: { csrf: tk, category: DIARY, title: '', content: '<p>날짜 시험</p>', created_at: '2021-05-06T07:08', created_at_shown: '2026-12-01T10:00', submit_id: 'f'.repeat(32) }, maxRedirects: 0 });
    const nbHtml = await nb.text();
    check('새 글: 작성일을 고친 뒤 입력 오류로 다시 그린 화면도 "처음 보여 준 작성일"을 그대로 (다시 저장해도 고친 날짜가 지켜짐)',
      nb.status() === 200 && nbHtml.includes('name="created_at_shown" value="2026-12-01T10:00"') && nbHtml.includes('value="2021-05-06T07:08"'), String(nb.status()));
    check('입력 오류로 다시 그린 화면도 처음 연 수정 시각(base_updated)을 그대로 유지', bad.status() === 200 && badHtml.includes('제목을 입력하세요') && badHtml.includes('name="base_updated" value="2000-01-01 00:00:00"'), String(bad.status()));
    const fresh = await A.request.post(B + '/write?id=' + ep2, { form: { ...form, title: '2화. 이름 없는 책', content: '<p>이름 없는 책 한 권이 문을 두드렸다.</p>', base_updated: base }, maxRedirects: 0 });
    check('동시 수정 확인: 화면을 연 뒤 바뀌지 않았으면 그대로 저장', fresh.status() === 302 || fresh.status() === 303, String(fresh.status()));
    // 기준 확인이 있는 저장이 성공하면 사진 기록도 새 본문대로 (조건을 건 사진 기록 문장이 성공한 저장에서는 실행됨)
    const formOf = async () => { await A.goto(B + '/write?id=' + ep2); return { base_updated: await A.getAttribute('input[name=base_updated]', 'value'), base_place: await A.getAttribute('input[name=base_place]', 'value', { timeout: 3000 }).catch(() => '') }; };
    const withImg = await A.request.post(B + '/write?id=' + ep2, { form: { ...form, title: '2화. 이름 없는 책', content: '<p>이름 없는 책 한 권이 문을 두드렸다.</p><p><img src="/uploads/2026/12/07120000_okimg01.jpg"></p>', ...(await formOf()) }, maxRedirects: 0 });
    const imgs2 = JSON.parse(d1(`SELECT key FROM post_images WHERE post_id = ${ep2}`))[0].results.map((x) => x.key).join(',');
    await A.request.post(B + '/write?id=' + ep2, { form: { ...form, title: '2화. 이름 없는 책', content: '<p>이름 없는 책 한 권이 문을 두드렸다.</p>', ...(await formOf()) }, maxRedirects: 0 });
    const imgs3 = JSON.parse(d1(`SELECT key FROM post_images WHERE post_id = ${ep2}`))[0].results.map((x) => x.key).join(',');
    check('동시 수정 확인: 저장이 성공하면 사진 기록도 새 본문대로 (넣으면 생기고 빼면 없어짐)', withImg.status() === 303 && imgs2.includes('okimg01') && !imgs3.includes('okimg01'), `${withImg.status()} ${imgs2} | ${imgs3}`);
    // 고치기 화면을 연 뒤 다른 곳에서 작품명을 바꿨으면(수정 시각은 그대로): 덮어쓰지 않고 안내, 다시 그린 화면의 작품명은 바뀐 이름
    const fb = await formOf();
    d1(`UPDATE posts SET series = '은빛 도서관 개정' WHERE id = ${ep2}`);
    const ren = await A.request.post(B + '/write?id=' + ep2, { form: { ...form, title: '2화 (옛 작품명 화면)', content: '<p>이름 없는 책 한 권이 문을 두드렸다.</p>', ...fb }, maxRedirects: 0 });
    const renHtml = await ren.text();
    const renRow = JSON.parse(d1(`SELECT title, series FROM posts WHERE id = ${ep2}`))[0].results[0];
    d1(`UPDATE posts SET series = '은빛 도서관' WHERE id = ${ep2}`);
    check('동시 수정 확인: 다른 곳에서 작품명을 바꿨으면 옛 작품명으로 떨어져 나가지 않음 (안내 + 바뀐 이름으로 다시 그림)',
      ren.status() === 200 && renHtml.includes('다른 곳에서 먼저 수정된 글입니다') && renRow.title === '2화. 이름 없는 책' && renRow.series === '은빛 도서관 개정' && /name="series"[^>]*value="은빛 도서관 개정"/.test(renHtml), `${ren.status()} ${renRow.title} ${renRow.series}`);
    // 내가 작품명을 고친 채 저장했는데 그사이 다른 곳에서도 작품명이 바뀌었으면: 안내 뒤 그 화면에서 그대로 다시 저장하면 저장됨
    // (다시 그린 화면의 기준이 지금 DB 값이어야 함 — 내가 고친 값을 기준으로 삼으면 같은 안내가 끝없이 되풀이됨)
    const fb2 = await formOf();
    d1(`UPDATE posts SET series = '은빛 도서관 개정2' WHERE id = ${ep2}`);
    const mineSeries = { ...form, title: '2화. 이름 없는 책', series: '은빛 도서관 3부', content: '<p>이름 없는 책 한 권이 문을 두드렸다.</p>' };
    const c1 = await A.request.post(B + '/write?id=' + ep2, { form: { ...mineSeries, ...fb2 }, maxRedirects: 0 });
    const c1Html = await c1.text();
    const hid = (nm) => ((c1Html.match(new RegExp(`name="${nm}" value="([^"]*)"`)) || [])[1] || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const again = await A.request.post(B + '/write?id=' + ep2, { form: { ...mineSeries, base_updated: hid('base_updated'), base_place: hid('base_place') }, maxRedirects: 0 });
    const againRow = JSON.parse(d1(`SELECT series FROM posts WHERE id = ${ep2}`))[0].results[0];
    d1(`UPDATE posts SET series = '은빛 도서관' WHERE id = ${ep2}; DELETE FROM series_info WHERE name IN ('은빛 도서관 3부', '은빛 도서관 개정2')`);
    check('동시 수정 확인: 작품명을 고친 채 안내를 받은 화면에서 다시 저장하면 저장됨 (같은 안내가 되풀이되지 않음)',
      c1.status() === 200 && c1Html.includes('다른 곳에서 먼저 수정된 글입니다') && again.status() === 303 && againRow.series === '은빛 도서관 3부', `${c1.status()} ${again.status()} ${againRow.series} ${hid('base_place')}`);
  }

  // ---------- 6. 검색 ----------
  const search = async (p, q) => { await p.goto(B + '/list?q=' + encodeURIComponent(q)); return Number((await text(p, '.list-head .count')).replace(/,/g, '')); };
  check('검색: 본문 단어', await search(V, '등불') === 1);
  check('검색: 소설 회차 포함 + 작품명 표시', (await V.content()).includes('연재 소설 · 은빛 도서관'));
  check('검색어 강조 <mark>', await V.locator('.item-link mark').count() >= 1);
  check('검색: 태그 이름(span/color) 안 걸림', await search(V, 'span') === 0 && await search(V, 'color') === 0);
  check('검색: 한글 30자 문장', await search(V, '달빛이 창문을 넘어 서가 위로 쏟아졌다') === 1);
  check('검색: 특수문자 % _ 오류 없음', await search(V, '100%_') === 0);
  check('검색: 방문자에겐 비공개 글 제외', await search(V, '아무도 모르는') === 0);
  check('검색: 관리자에겐 비공개 글 포함', await search(A, '아무도 모르는') === 1);
  check('검색: 게임명으로 모아 보기', (await V.goto(B + '/?game=' + encodeURIComponent('별의 잔향')), Number(await text(V, '.list-head .count')) === 1));

  // ---------- 7. 댓글 ----------
  await V.goto(B + '/post?id=' + gameId);
  const vcomment = async (name, pw, content, secret = false) => {
    await V.fill('.cmt-form input[name=name]', name); await V.fill('.cmt-form input[name=password]', pw); await V.fill('.cmt-form textarea', content);
    if (secret) await V.check('.cmt-form input[name=secret]');
    await Promise.all([V.waitForNavigation(), V.click('.cmt-form button[type=submit]')]);
  };
  await vcomment('별지기', 'pass1234', '저도 진엔딩 봤어요!');
  check('댓글 작성', (await V.content()).includes('저도 진엔딩 봤어요!'));
  check('댓글 비밀번호 칸 minlength=6 (브라우저에서 먼저 막음)', (await V.getAttribute('.cmt-form input[name=password]', 'minlength')) === '6');
  await V.evaluate(() => document.querySelector('.cmt-form input[name=password]').removeAttribute('minlength')); // 서버 쪽 검사도 확인
  await vcomment('짧은비번', 'abcde', '비밀번호 5자');
  check('댓글 비밀번호 6자 미만 거부', (await V.content()).includes('6자 이상'));
  await V.goto(B + '/post?id=' + gameId);
  await vcomment('무명', 'pass1234', '사칭 시도');
  check('관리자 이름 사칭 차단', (await V.content()).includes('사용할 수 없는 이름입니다'));
  await V.goto(B + '/post?id=' + gameId);
  await vcomment('비밀손님', 'secret99', '비밀 내용입니다', true);
  await V.goto(B + '/post?id=' + gameId);
  check('비밀 댓글: 방문자에겐 잠김', (await V.content()).includes('비밀 댓글입니다') && !(await V.content()).includes('비밀 내용입니다'));
  const secretLi = V.locator('li.cmt[data-secret="1"]').first();
  await secretLi.locator('[data-act=unlock]').click();
  await secretLi.locator('form[data-for=unlock] input[type=password]').fill('wrongpw');
  await secretLi.locator('form[data-for=unlock] button[type=submit]').click();
  await secretLi.locator('.cmt-msg').filter({ hasText: /./ }).waitFor({ timeout: 15000 });
  check('비밀 댓글: 틀린 비밀번호', (await secretLi.locator('.cmt-msg').innerText()).includes('맞지 않습니다'));
  await secretLi.locator('form[data-for=unlock] input[type=password]').fill('secret99');
  await secretLi.locator('form[data-for=unlock] button[type=submit]').click();
  await secretLi.locator('.cmt-text', { hasText: '비밀 내용입니다' }).waitFor({ timeout: 15000 }).catch(() => {});
  check('비밀 댓글: 맞는 비밀번호로 열람', (await secretLi.innerText()).includes('비밀 내용입니다'));
  // 수정
  const firstLi = V.locator('li.cmt', { hasText: '저도 진엔딩 봤어요!' }).first();
  await firstLi.locator('.cmt-btns [data-act=edit]').click();
  await firstLi.locator('form[data-for=edit] textarea').fill('저도 진엔딩 봤어요! (수정)');
  await firstLi.locator('form[data-for=edit] input[type=password]').fill('pass1234');
  await Promise.all([V.waitForNavigation(), firstLi.locator('form[data-for=edit] button[type=submit]').click()]);
  check('댓글 수정 + (수정됨)', (await V.content()).includes('(수정)') && (await V.content()).includes('(수정됨)'));
  check('댓글 오류 문구 주입 무시 (?cerr=constructor)', (await V.goto(B + `/post?id=${gameId}&cerr=constructor`), await V.locator('.comments .error').count() === 0));
  // 관리자: 알림 + 답글
  await A.goto(B + '/list');
  check('관리자 새 댓글 알림', await A.locator('#notify').count() === 1 && (await A.locator('#notify').innerText()).includes('새 댓글'));
  await A.goto(B + '/post?id=' + gameId);
  const aLi = A.locator('li.cmt', { hasText: '진엔딩 봤어요' }).first();
  await aLi.locator('[data-act=reply]').click();
  await aLi.locator('form[data-for=reply] textarea').fill('감사합니다!');
  await Promise.all([A.waitForNavigation(), aLi.locator('form[data-for=reply] button[type=submit]').click()]);
  check('관리자 답글 (관리자 배지)', (await A.content()).includes('감사합니다!') && (await A.locator('.cmt-reply .cmt-badge:not(.lock)').first().textContent()) === '관리자');
  const seen = A.waitForRequest((q) => q.url().includes('/notifications/seen'), { timeout: 15000 }).catch(() => null);
  await A.locator('#notify [data-notify-read]').click().catch(() => {});
  await seen; await A.waitForTimeout(1000); await A.goto(B + '/list');
  check('알림 모두 확인 후 사라짐', await A.locator('#notify').count() === 0);
  // 방문자 삭제 (답글 달린 댓글 → 자리 남김)
  await V.goto(B + '/post?id=' + gameId);
  const delLi = V.locator('li.cmt', { hasText: '진엔딩 봤어요' }).first();
  await delLi.locator('.cmt-btns [data-act=delete]').click();
  await delLi.locator('form[data-for=delete] input[type=password]').fill('pass1234');
  await Promise.all([V.waitForNavigation(), delLi.locator('form[data-for=delete] button[type=submit]').click()]);
  check('답글 달린 댓글 삭제 → "삭제된 댓글입니다."', (await V.content()).includes('삭제된 댓글입니다') && (await V.content()).includes('감사합니다!'));
  // 도배 제한
  let limited = false;
  for (let i = 0; i < 6 && !limited; i++) {
    await V.goto(B + '/post?id=' + ep1);
    await vcomment('도배' + i, 'pass1234', '도배 ' + i);
    limited = (await V.content()).includes('너무 잦습니다');
  }
  check('댓글 도배 제한 (10분 5개)', limited);
  // 사이트 전체 한도: 주소를 바꿔 가며 도배해도, 방문자 댓글이 10분에 60개를 넘으면 잠시 받지 않음 (관리자 답글은 상관없음)
  {
    const kst = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
    // (도배 제한은 작성 기록 comment_log 로 셈)
    d1(`INSERT INTO comment_log (ip_hash, ip48, created_at) SELECT 'bot' || value, 'bot' || value, '${kst}' FROM json_each('[${Array.from({ length: 60 }, (_, i) => i).join(',')}]')`);
    const r1 = await V.request.post(B + '/comment', { form: { action: 'create', post_id: String(ep1), name: '새손님', password: 'pass1234', content: '안녕하세요', website: '' }, headers: { 'CF-Connecting-IP': '198.51.100.77', Origin: B }, maxRedirects: 0 });
    check('댓글 사이트 전체 한도 (10분 60개) → 다른 곳에서 와도 잠시 받지 않음', /cerr=busy/.test(r1.headers()['location'] || ''), r1.headers()['location']);
    d1("DELETE FROM comment_log WHERE ip_hash LIKE 'bot%'");
  }
  // 사람마다의 댓글 한도는 IPv6 /64 로: 같은 통신사(/48) 안의 다른 사람은 막히지 않음
  const logMark = JSON.parse(d1('SELECT COALESCE(MAX(rowid), 0) AS n FROM comment_log'))[0].results[0].n; // 아래 시험들이 남긴 작성 기록은 끝에 지움
  {
    const post6 = (ip, i) => V.request.post(B + '/comment', { form: { action: 'create', post_id: String(ep1), name: '육사' + i, password: 'pass1234', content: '안녕 ' + i, website: '' }, headers: { 'CF-Connecting-IP': ip, Origin: B }, maxRedirects: 0 });
    let last = '';
    for (let i = 0; i < 6; i++) last = (await post6('2001:db8:aa:1::' + (i + 5), i)).headers()['location'] || ''; // 같은 /64 안에서 주소를 바꿔도 한 사람으로 셈
    const ok6 = await post6('2001:db8:aa:2::5', 9); // 같은 /48 의 다른 /64
    const other = ok6.headers()['location'] || '';
    check('댓글 한도: 한 사람(/64)은 10분 5개(주소를 바꿔도), 같은 /48 의 다른 사람은 따로', /cerr=rate/.test(last) && ok6.status() === 303 && /#c\d+$/.test(other), `${last} | ${ok6.status()} ${other}`);
    // 같은 /48 전체 한도(10분 30개, DB 에서 셈): /64 를 바꿔 가며 써도 막힘.
    // (서버 메모리의 1분 제한이 먼저 걸리지 않게, 다른 /48 에서 댓글 하나만 실제로 쓰고 나머지 29개는 DB 에 직접 넣음)
    const first = await post6('2001:db8:bb:1::5', 50);
    const k48 = JSON.parse(d1("SELECT ip48 FROM comments WHERE name = '육사50'"))[0].results[0].ip48;
    const kstNow = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
    d1(`INSERT INTO comment_log (ip_hash, ip48, created_at) SELECT 'fill' || value, '${k48}', '${kstNow}' FROM json_each('[${Array.from({ length: 29 }, (_, i) => i).join(',')}]')`);
    const wide = (await post6('2001:db8:bb:2::5', 51)).headers()['location'] || '';
    check('댓글 한도: /64 를 바꿔 가며 써도 같은 /48 전체 한도(DB)에서 막힘', first.status() === 303 && /^[0-9a-f]{24}$/.test(k48) && /cerr=busy/.test(wide), `${first.status()} ${k48} ${wide}`);
    d1("DELETE FROM comments WHERE name LIKE '육사%'");
    d1("DELETE FROM comment_log WHERE ip_hash LIKE 'fill%'");
  }
  // 자기 댓글을 지워도 도배 제한이 풀리지 않음 (댓글 표가 아니라 작성 기록으로 셈)
  {
    const ip = { 'CF-Connecting-IP': '198.51.100.91', Origin: B };
    const mk = (i) => V.request.post(B + '/comment', { form: { action: 'create', post_id: String(ep1), name: '지우개' + i, password: 'pass1234', content: '지울 댓글 ' + i, website: '' }, headers: ip, maxRedirects: 0 });
    let gone = 0;
    for (let i = 0; i < 5; i++) {
      const id = ((await mk(i)).headers()['location'] || '').match(/#c(\d+)$/);
      if (!id) continue;
      const del = await V.request.post(B + '/comment', { form: { action: 'delete', post_id: String(ep1), id: id[1], password: 'pass1234' }, headers: ip, maxRedirects: 0 });
      if (del.status() === 303) gone++;
    }
    const left = JSON.parse(d1("SELECT COUNT(*) AS n FROM comments WHERE name LIKE '지우개%'"))[0].results[0].n;
    const sixth = (await mk(5)).headers()['location'] || '';
    check('댓글 도배 제한: 자기 댓글을 지워 가며 써도 10분 5개에서 막힘', gone === 5 && left === 0 && /cerr=rate/.test(sixth), `${gone} ${left} ${sixth}`);
    d1(`DELETE FROM comment_log WHERE rowid > ${logMark}`); // 육사·지우개 시험의 작성 기록 정리 (뒤 시험이 사이트 전체 한도에 걸리지 않게)
  }
  // 댓글 비밀번호: 사이트 전체 상한(10분 100번)에 닿으면 남의 시도는 잠시 받지 않지만, 글쓴이(같은 /64) 자신은 그대로 시도할 수 있음
  {
    const author = { 'CF-Connecting-IP': '198.51.100.95', Origin: B };
    const mk = await V.request.post(B + '/comment', { form: { action: 'create', post_id: String(ep1), name: '상한시험', password: 'pass1234', content: '상한 시험 댓글', website: '' }, headers: author, maxRedirects: 0 });
    const cid = ((mk.headers()['location'] || '').match(/#c(\d+)$/) || [])[1];
    const kst = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
    const tryDel = async (hd) => (await V.request.post(B + '/comment', { form: { action: 'delete', post_id: String(ep1), id: String(cid), password: 'wrong-pass' }, headers: hd, maxRedirects: 0 })).headers()['location'] || '';
    // 틀린 시도 하나는 기록 한 줄 (예전엔 네 줄)
    const mark = JSON.parse(d1('SELECT COALESCE(MAX(rowid), 0) AS m FROM comment_fails'))[0].results[0].m;
    const one = await tryDel({ 'CF-Connecting-IP': '203.0.113.97', Origin: B });
    let rows = {};
    try { rows = JSON.parse(d1(`SELECT COUNT(*) AS n, MAX(cid) AS c, MAX(ip48 IS NOT NULL) AS w FROM comment_fails WHERE rowid > ${mark}`))[0].results[0]; } catch (e) { rows = { err: '칸 없음' }; }
    check('댓글 비밀번호: 틀린 시도 하나는 기록 한 줄 (이 사람·/48·댓글 번호를 한 줄에)', /cerr=pw(&|#|$)/.test(one) && rows.n === 1 && String(rows.c) === String(cid) && rows.w === 1, `${one} ${JSON.stringify(rows)}`);
    d1(`INSERT INTO comment_fails (ip_hash, created_at) SELECT 'filler', '${kst}' FROM json_each('[${Array.from({ length: 100 }, (_, i) => i).join(',')}]')`);
    const other = await tryDel({ 'CF-Connecting-IP': '203.0.113.96', Origin: B });
    const own = await tryDel(author);
    d1("DELETE FROM comment_fails WHERE ip_hash = 'filler'");
    check('댓글 비밀번호: 사이트 전체 상한에 닿으면 남의 시도는 잠시 거절, 글쓴이 자신은 그대로 확인', !!cid && /cerr=pwbusy/.test(other) && /cerr=pw(&|#|$)/.test(own), `${other} | ${own}`);
    // 글쓴이도 같은 /48 전체 한도(50번)는 받음 (자기 댓글을 써 놓고 /64 를 바꿔 가며 틀려 기록을 끝없이 쓰지 못하게)
    const v6 = { 'CF-Connecting-IP': '2001:db8:cc:1::5', Origin: B };
    const mk6 = await V.request.post(B + '/comment', { form: { action: 'create', post_id: String(ep1), name: '상한시험', password: 'pass1234', content: '상한 시험 댓글 6', website: '' }, headers: v6, maxRedirects: 0 });
    const cid6 = ((mk6.headers()['location'] || '').match(/#c(\d+)$/) || [])[1];
    const del6 = async (hd) => (await V.request.post(B + '/comment', { form: { action: 'delete', post_id: String(ep1), id: String(cid6), password: 'wrong-pass' }, headers: hd, maxRedirects: 0 })).headers()['location'] || '';
    const before = await del6(v6);
    let w48 = '';
    try { w48 = JSON.parse(d1(`SELECT ip48 FROM comment_fails WHERE cid = ${Number(cid6)} ORDER BY rowid DESC LIMIT 1`))[0].results[0].ip48; } catch (e) { /* 예전 구조 */ }
    if (w48) d1(`INSERT INTO comment_fails (ip_hash, ip48, created_at) SELECT 'filler', '${w48}', '${kst}' FROM json_each('[${Array.from({ length: 50 }, (_, i) => i).join(',')}]')`);
    const after = await del6(v6);
    d1("DELETE FROM comment_fails WHERE ip_hash = 'filler'");
    d1("DELETE FROM comments WHERE name = '상한시험'");
    check('댓글 비밀번호: 글쓴이도 같은 /48 전체 한도에서는 막힘', !!cid6 && /cerr=pw(&|#|$)/.test(before) && /cerr=locked/.test(after), `${before} | ${after}`);
  }
  // 이름의 눈에 안 보이는 글자·띄어쓰기로 관리자 이름 검사를 피하지 못함
  {
    const nm = (name) => V.request.post(B + '/comment', { form: { action: 'create', post_id: String(ep1), name, password: 'pass1234', content: '사칭', website: '' }, headers: { 'CF-Connecting-IP': '198.51.100.92', Origin: B }, maxRedirects: 0 });
    const r1 = (await nm('관\u200b리자')).headers()['location'] || '';
    const r2 = (await nm('관 리 자')).headers()['location'] || '';
    const r3 = (await nm('\u3164')).headers()['location'] || '';
    const r4 = (await nm('ａｄｍｉｎ')).headers()['location'] || ''; // 전각 글자
    const r5 = (await nm('관리자'.normalize('NFD'))).headers()['location'] || ''; // 풀어쓴 한글(자모)
    const r6 = (await nm('관리자\u180B')).headers()['location'] || ''; // 몽골 이체 선택자 (보이지 않음)
    const r7 = (await nm('аdmіn')).headers()['location'] || ''; // 키릴 а·і 를 섞은 닮은꼴
    check('댓글 이름: 몽골 이체 선택자·키릴 닮은꼴로도 관리자 사칭 불가', /cerr=name/.test(r6) && /cerr=name/.test(r7), `${r6} | ${r7}`);
    // 서식 문자(행간 주석 기호 U+FFF9)·대문자 닮은꼴(그리스 Μ·키릴 М·체로키 Ꭺ·작은 대문자·소문자 엘)로도 사칭 불가
    const more = [];
    for (const x of ['관\uFFF9리자', 'ADΜIN', 'ADМIN', 'ᎪDMIN', 'ᴀᴅᴍɪɴ', 'admlN']) more.push((await nm(x)).headers()['location'] || '');
    check('댓글 이름: 서식 문자·대문자 닮은꼴(그리스·키릴·체로키·작은 대문자)로도 관리자 사칭 불가', more.every((x) => /cerr=name/.test(x)), more.join(' | '));
    // 터키어 İ(소문자로 바꾸면 윗점 U+0307 이 붙음)·체로키 소문자 닮은꼴로도 사칭 불가
    const nm2 = (name) => V.request.post(B + '/comment', { form: { action: 'create', post_id: String(ep1), name, password: 'pass1234', content: '사칭', website: '' }, headers: { 'CF-Connecting-IP': '198.51.100.95', Origin: B }, maxRedirects: 0 });
    const tr = [];
    for (const x of ['ADMİN', 'ꭺdmin']) tr.push((await nm2(x)).headers()['location'] || '');
    check('댓글 이름: 터키어 İ·체로키 소문자 닮은꼴로도 관리자 사칭 불가', tr.every((x) => /cerr=name/.test(x)), tr.join(' | '));
    // 저장하는 이름은 쓴 모양 그대로 (NFKC 로 바꾸지 않음: 'ㅋㅋ'·'①'·이모지가 바뀌거나 쪼개지지 않게)
    const keepName = 'ㅋㅋ①👨\u200d👩\u200d👧❤\ufe0f';
    const kn = await V.request.post(B + '/comment', { form: { action: 'create', post_id: String(ep1), name: keepName + '\u200b', password: 'pass1234', content: '이름 모양 시험', website: '' }, headers: { 'CF-Connecting-IP': '198.51.100.94', Origin: B }, maxRedirects: 0 });
    const knRow = JSON.parse(d1("SELECT name FROM comments WHERE content = '이름 모양 시험'"))[0].results[0] || {};
    d1("DELETE FROM comments WHERE content = '이름 모양 시험'");
    check('댓글 이름: 쓴 모양 그대로 저장 (ㅋㅋ·①·이모지 유지, 폭 0 공백만 지움)', kn.status() === 303 && knRow.name === keepName, `${kn.status()} ${JSON.stringify(knRow.name)}`);
    check('댓글 이름: 눈에 안 보이는 글자·띄어쓰기로 관리자 사칭 불가, 빈칸처럼 보이는 이름도 거절', /cerr=name/.test(r1) && /cerr=name/.test(r2) && /cerr=empty/.test(r3), `${r1} | ${r2} | ${r3}`);
    check('댓글 이름: 전각 글자·풀어쓴 한글로도 관리자 사칭 불가 (NFKC)', /cerr=name/.test(r4) && /cerr=name/.test(r5), `${r4} | ${r5}`);
  }
  // 스크립트를 끈 브라우저: 수정·삭제 칸이 버튼 대신 그대로 보임 / 켠 브라우저: 버튼을 눌러야 펼침
  {
    const noJs = await b.newContext({ javaScriptEnabled: false });
    const nj = await noJs.newPage();
    await nj.goto(B + '/post?id=' + gameId);
    const njShown = await nj.locator('#comments li.cmt:not(.cmt-admin) form[data-for=delete]').first().isVisible();
    const njAdmin = await nj.locator('#comments li.cmt-admin form[data-for=delete]').count();
    const njBtns = await nj.locator('#comments .cmt-btns').first().isVisible();
    await noJs.close();
    await V.goto(B + '/post?id=' + gameId);
    const jsHidden = await V.locator('#comments li.cmt:not(.cmt-admin) form[data-for=delete]').first().isHidden();
    check('스크립트를 끈 브라우저: 댓글 수정·삭제 칸이 그대로 보임(켜면 버튼으로 펼침), 방문자가 보는 관리자 댓글엔 삭제 칸 없음', njShown && !njBtns && jsHidden && njAdmin === 0, `${njShown} ${njBtns} ${jsHidden} ${njAdmin}`);
  }
  // 조회수 쿠키: 글마다 본 시각을 같이 적음 (24시간 지난 글은 다시 셈)
  {
    const vc = await b.newContext({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) seen-test' });
    const vr = await vc.request.get(B + '/post?id=' + gameId, { headers: { 'CF-Connecting-IP': '198.51.100.93' } });
    const sc = vr.headers()['set-cookie'] || '';
    const old = Math.floor(Date.now() / 60000) - 25 * 60; // 25시간 전에 본 것으로 적힌 쿠키 → 다시 셈
    const vr2 = await vc.request.get(B + '/post?id=' + gameId, { headers: { 'CF-Connecting-IP': '198.51.100.93', Cookie: `site_seen=${gameId}-${old.toString(36)}` } });
    const sc2 = vr2.headers()['set-cookie'] || '';
    await vc.close();
    check('조회수 쿠키: 글마다 본 시각을 적고, 24시간 지난 글은 다시 셈', new RegExp(`site_seen=${gameId}-[0-9a-z]+`).test(sc) && /site_seen=/.test(sc2), `${sc.slice(0, 40)} | ${sc2.slice(0, 40)}`);
  }
  // 설정 저장 충돌: 설정 화면을 연 뒤 다른 창에서 카테고리가 바뀌었으면 저장하지 않고 지금 목록으로 다시 그림
  {
    await A.goto(B + '/settings');
    const tk = await A.getAttribute('#settings-form input[name=csrf]', 'value');
    const cj = await A.getAttribute('#categories-json', 'value');
    const base = await A.getAttribute('#settings-form input[name=cats_base]', 'value');
    const before = JSON.parse(d1("SELECT v FROM settings WHERE k = 'categories'"))[0].results[0].v;
    const r = await A.request.post(B + '/settings', { form: { csrf: tk, site_title: '충돌 시험', categories_json: cj, cats_base: 'zzz', tab: 'category', move_to: '0' }, maxRedirects: 0 });
    const html = await r.text();
    const after = JSON.parse(d1("SELECT v FROM settings WHERE k = 'categories'"))[0].results[0].v;
    const title = JSON.parse(d1("SELECT v FROM settings WHERE k = 'site_title'"))[0].results[0].v;
    check('설정 저장 충돌: 다른 창에서 카테고리가 바뀌었으면 저장하지 않고 안내', r.status() === 200 && html.includes('다른 창에서 카테고리가 수정되었습니다') && before === after && title === '시험 사이트' && !!base, `${r.status()} ${title}`);    // 카테고리 이름만 바뀌어도(주소는 그대로) 알아챔: 이 창의 옛 이름으로 덮어쓰지 않게
    d1(`UPDATE settings SET v = json_set(v, '$[0].name', '다른 창 이름') WHERE k = 'categories'`);
    const r2 = await A.request.post(B + '/settings', { form: { csrf: tk, site_title: '충돌 시험', categories_json: cj, cats_base: base, tab: 'category', move_to: '0' }, maxRedirects: 0 });
    const html2 = await r2.text();
    const name2 = JSON.parse(d1("SELECT json_extract(v, '$[0].name') AS n FROM settings WHERE k = 'categories'"))[0].results[0].n;
    d1(`UPDATE settings SET v = '${before.replace(/'/g, "''")}' WHERE k = 'categories'`);
    check('설정 저장 충돌: 다른 창에서 카테고리 이름만 바꿔도 알아채고 덮어쓰지 않음', r2.status() === 200 && html2.includes('다른 창에서 카테고리가 수정되었습니다') && name2 === '다른 창 이름', `${r2.status()} ${name2}`);
  }
  // 사진 올리기: 한도를 훨씬 넘는 큰 요청은 읽기 전에 거절(413)
  {
    await A.goto(B + '/write');
    const tk = await csrf();
    // 서버가 다 받기 전에 413 으로 끊으면 보내던 쪽이 EPIPE·ECONNRESET 을 낼 수 있음 → 그것도 "읽기 전에 거절"로 인정
    let st;
    try { st = String((await A.request.post(B + '/upload', { headers: { 'X-CSRF-Token': tk }, multipart: { file: { name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(28 * 1024 * 1024) } } })).status()); } catch (e) { st = /EPIPE|ECONNRESET|socket hang up/i.test(String(e)) ? 'cut' : String(e).slice(0, 80); }
    check('사진 올리기: 한도를 훨씬 넘는 요청은 읽기 전에 거절(413)', st === '413' || st === 'cut', st);
  }
  // 양식이 아닌 요청은 "잘못된 요청"(400)으로 끝남 → 관리자 서버 오류 기록에 쌓이지 않음
  {
    const bad = await Promise.all(['/comment', '/login'].map((u) => V.request.post(B + u, { data: 'x', headers: { 'Content-Type': 'text/plain', Origin: B }, maxRedirects: 0 })));
    check('양식이 아닌 댓글·로그인 요청 → 400 (서버 오류 아님)', bad.every((r) => r.status() === 400), bad.map((r) => r.status()).join(','));
  }
  // 엄청 큰 쪽 번호를 넣어도 서버 오류가 아님
  {
    const huge = '99999999999999999999999';
    const rs = await Promise.all([`/list?q=x&page=${huge}`, `/list?game=x&page=${huge}`, `/list?page=${huge}`].map((u) => V.request.get(B + u)));
    check('엄청 큰 쪽 번호 → 서버 오류 아님', rs.every((r) => r.status() === 200), rs.map((r) => r.status()).join(','));
  }
  // 너무 큰 방문자 요청은 읽지 않음 (413)
  {
    const big = await V.request.post(B + '/comment', { form: { post_id: String(gameId), name: 'x', content: 'x'.repeat(70 * 1024) }, headers: { Origin: B }, maxRedirects: 0 });
    check('방문자의 너무 큰 요청 → 413', big.status() === 413, String(big.status()));
  }
  // 형식이 잘못된 조건부 머리글(If-None-Match)로 사진을 요청해도 서버 오류가 아님
  {
    const odd = await Promise.all(['abc', '"', '"a" "b"'].map((v) => V.request.get(B + up.j.location, { headers: { 'If-None-Match': v } })));
    check('잘못된 If-None-Match → 사진은 그대로 (서버 오류 아님)', odd.every((r) => r.status() === 200), odd.map((r) => r.status()).join(','));
  }
  // 방문자 검색은 같은 곳에서 1분에 30번까지
  {
    let last = 0;
    for (let k = 0; k < 31; k++) last = (await V.request.get(B + '/list?q=' + encodeURIComponent('검색' + k), { headers: { 'CF-Connecting-IP': '203.0.113.9' } })).status();
    check('방문자 검색 31번째 → 429', last === 429, String(last));
  }
  // 다른 사이트에서 보낸 로그아웃 요청은 무시
  {
    const x = await A.request.post(B + '/logout', { form: { csrf: 'x' }, headers: { Origin: 'https://evil.example' }, maxRedirects: 0 });
    await A.goto(B + '/list');
    check('다른 사이트에서 보낸 로그아웃 → 무시 (로그인 유지)', x.status() === 303 && !(x.headers()['set-cookie'] || '') && await A.locator('#admin-gear').count() === 1);
    // 로그인 쿠키 없이(이미 끊긴 상태) 온 로그아웃: 이 사이트 화면에서 보냈다는 표시(Origin·Sec-Fetch-Site)가 없으면 정리 표시(site_bye)를 주지 않음
    const anon = await b.newContext({ userAgent: UA });
    const y = await anon.request.post(B + '/logout', { form: { csrf: 'x' }, maxRedirects: 0 });
    const z = await anon.request.post(B + '/logout', { form: { csrf: 'x' }, headers: { Origin: B }, maxRedirects: 0 });
    const w = await anon.request.post(B + '/logout', { form: { csrf: 'x' }, headers: { Origin: B, 'Sec-Fetch-Site': 'cross-site' }, maxRedirects: 0 });
    check('끊긴 로그인의 로그아웃: 이 사이트에서 보낸 것만 브라우저 정리 표시를 줌', !/site_bye/.test(y.headers()['set-cookie'] || '') && /site_bye=1/.test(z.headers()['set-cookie'] || '') && !/site_bye/.test(w.headers()['set-cookie'] || ''),
      `${y.headers()['set-cookie']} | ${z.headers()['set-cookie']} | ${w.headers()['set-cookie']}`);
    await anon.close();
  }
  // 편집기(TinyMCE)를 불러오지 못해도 글쓰기 칸에 쓴 내용이 그대로 저장됨
  {
    const fc = await b.newContext({ userAgent: UA }); const F = await fc.newPage();
    await F.goto(B + '/login'); await F.fill('input[name=password]', PW); await Promise.all([F.waitForNavigation(), F.click('button[type=submit]')]);
    await F.route('**/tinymce.min.js*', (route) => route.abort());
    await F.goto(B + '/write');
    await F.fill('input[name=title]', '편집기 없이 쓴 글');
    await F.fill('#editor-area', '<p>편집기 없이 쓴 본문</p>');
    await Promise.all([F.waitForNavigation(), F.click('.write-bar button[type=submit]')]);
    const fid = Number(new URL(F.url()).searchParams.get('id'));
    check('편집기를 못 불러와도 글쓰기 칸 내용이 저장됨', fid > 0 && (await F.content()).includes('편집기 없이 쓴 본문'));
    await F.goto(B + '/settings'); // 보안 토큰이 있는 화면에서 지우기 요청 (다음 시험들의 글 수가 바뀌지 않게)
    await F.evaluate(async (id) => { const fd = new FormData(); fd.append('csrf', document.querySelector('input[name=csrf]').value); fd.append('id', id); await fetch('/delete', { method: 'POST', body: fd }); }, String(fid));
    await fc.close();
  }

  // ---------- 8. 프로필·첫 페이지·파비콘 ----------
  // 프로필 페이지 편집 버튼: 첫 페이지처럼 프로필 페이지 오른쪽 위에. 설정 화면의 안내 문장에도 같은 곳으로 가는 작은 버튼
  await A.goto(B + '/settings');
  check('설정 → 프로필 탭 맨 위: 안내 문장 안에 프로필 페이지·편집 화면으로 가는 링크', await A.locator('#panel-profile .hint').first().locator('a[href="/about"], a.btn.sm[href="/about/edit"]').count() === 2);
  await A.goto(B + '/about');
  check('관리자: 프로필 페이지 오른쪽 위 편집 버튼', await A.locator('main .home-tools a[href="/about/edit"]').count() === 1);
  // 방금 도배 시험으로 생긴 새 댓글 알림이 오른쪽 위 버튼을 덮으므로, 사람처럼 ×로 닫고 누름
  if (await A.locator('#notify [data-notify-close]').count()) { await A.click('#notify [data-notify-close]'); await A.locator('#notify').waitFor({ state: 'detached' }); }
  await Promise.all([A.waitForNavigation(), A.click('main .home-tools a[href="/about/edit"]')]);
  // 다크 모드(직접 고름·기기 설정 따름 둘 다)에서 프로필 사진 미리보기 테두리가 밝은 라이트 색으로 남지 않음
  {
    const light = 'rgb(239, 232, 251)';
    const border = () => A.evaluate(() => getComputedStyle(document.querySelector('.pe-photo-prev')).borderTopColor);
    const theme0 = await A.evaluate(() => document.documentElement.getAttribute('data-theme'));
    await A.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    const picked = await border();
    await A.evaluate(() => document.documentElement.removeAttribute('data-theme'));
    await A.emulateMedia({ colorScheme: 'dark' });
    const device = await border();
    await A.emulateMedia({ colorScheme: null });
    await A.evaluate((t) => { if (t) document.documentElement.setAttribute('data-theme', t); }, theme0);
    check('다크 모드: 프로필 사진 미리보기 테두리도 어두운 색 (직접 고름·기기 설정)', picked !== light && device !== light, `${picked} | ${device}`);
  }
  await A.fill('[data-f=nickname]', '시험관리자'); await A.fill('[data-f=tagline]', '게임과 소설을 좋아함');
  await A.fill('[data-tag-input]', 'RPG'); await A.click('[data-tag-add]');
  await Promise.all([A.waitForNavigation(), A.click('#profile-form .actions button[type=submit]')]);
  check('프로필 저장 → 닉네임·키워드', (await text(A, '.pf-name')) === '시험관리자' && (await A.content()).includes('#RPG'));
  // 같은 글쓰기 화면에서 저장을 두 번 보내도(느린 연결에서 다시 누름 등) 새 글은 하나만
  {
    await A.goto(B + '/write?cat=' + DIARY);
    const ids = await A.evaluate(async () => {
      const f = document.getElementById('write-form');
      const fd = new FormData(f); fd.set('title', '두 번 저장한 글'); fd.set('content', '<p>한 번만</p>');
      const go = () => fetch(f.action, { method: 'POST', body: fd }).then((r) => new URL(r.url).searchParams.get('id'));
      return Promise.all([go(), go()]);
    });
    const n = JSON.parse(d1("SELECT COUNT(*) AS n FROM posts WHERE title = '두 번 저장한 글'"))[0].results[0].n;
    check('같은 화면에서 두 번 보낸 저장 → 새 글은 하나, 둘 다 그 글로', n === 1 && ids[0] && ids[0] === ids[1], `${n} ${ids}`);
    d1("DELETE FROM posts WHERE title = '두 번 저장한 글'");
    // 비공개 글을 저장한 뒤 뒤로 가기로 돌아와(같은 화면) 고쳐서 다시 저장: 처음 글을 고침 (사진은 계속 비공개 글의 것)
    const up3 = await upload(FX('clean.png'), 'image/png');
    await A.goto(B + '/write?cat=' + DIARY);
    const [d1Id, d2Id] = await A.evaluate(async (img) => {
      const f = document.getElementById('write-form');
      const fd = new FormData(f); fd.set('title', '비공개 다시 저장'); fd.set('content', `<p>처음</p><p><img src="${img}"></p>`); fd.set('is_private', '1');
      const first = new URL((await fetch(f.action, { method: 'POST', body: fd })).url).searchParams.get('id');
      fd.set('title', '비공개 다시 저장 (고침)'); fd.set('content', `<p>고친 내용</p><p><img src="${img}"></p>`);
      const second = new URL((await fetch(f.action, { method: 'POST', body: fd })).url).searchParams.get('id');
      return [first, second];
    }, up3.j.location);
    const rows = JSON.parse(d1("SELECT id, title, is_private FROM posts WHERE title LIKE '비공개 다시 저장%'"))[0].results;
    const vimg = await V.request.get(B + up3.j.location);
    check('뒤로 가기로 돌아와 고쳐서 다시 저장 → 처음 글이 고쳐지고(하나), 비공개 사진은 계속 방문자에게 안 보임',
      rows.length === 1 && rows[0].title.includes('고침') && rows[0].is_private === 1 && d1Id === d2Id && vimg.status() === 404, `${JSON.stringify(rows)} ${vimg.status()}`);
    d1("DELETE FROM posts WHERE title LIKE '비공개 다시 저장%'");
    // 새 글 저장 → 그 글을 고치는 화면(/write?id=)에서 고쳐 저장 → 뒤로 가기로 처음 새 글 화면에서 다시 저장:
    // 고친 글을 덮어쓰지 않고 새 글이 생김 (고치면 그 글은 처음 새 글 화면과의 연결이 끊김)
    await A.goto(B + '/write?cat=' + DIARY);
    const [eFirst, eAgain] = await A.evaluate(async () => {
      const f = document.getElementById('write-form');
      const fd = new FormData(f); fd.set('title', '고친 뒤 옛 화면'); fd.set('content', '<p>처음</p>');
      const first = new URL((await fetch(f.action, { method: 'POST', body: fd })).url).searchParams.get('id');
      const page = new DOMParser().parseFromString(await (await fetch('/write?id=' + first)).text(), 'text/html');
      const ef = page.getElementById('write-form');
      const efd = new FormData(ef); efd.set('title', '고친 뒤 옛 화면 (고친 글)'); efd.set('content', '<p>고친 내용</p>');
      await fetch(ef.getAttribute('action') || ('/write?id=' + first), { method: 'POST', body: efd });
      fd.set('title', '고친 뒤 옛 화면 (옛 화면)'); fd.set('content', '<p>옛 화면 내용</p>');
      const again = new URL((await fetch(f.action, { method: 'POST', body: fd })).url).searchParams.get('id');
      return [first, again];
    });
    const eRows = JSON.parse(d1("SELECT id, title FROM posts WHERE title LIKE '고친 뒤 옛 화면%' ORDER BY id"))[0].results;
    check('고친 글은 옛 새 글 화면에서 다시 저장해도 덮어쓰지 않음 (새 글이 생김)',
      eRows.length === 2 && eRows.some((r) => String(r.id) === eFirst && r.title.endsWith('(고친 글)')) && eAgain !== eFirst && eRows.some((r) => String(r.id) === eAgain && r.title.endsWith('(옛 화면)')), `${JSON.stringify(eRows)} ${eFirst} ${eAgain}`);
    d1("DELETE FROM posts WHERE title LIKE '고친 뒤 옛 화면%'");
    // 새 글을 저장한 지 10분이 지난 뒤 같은 화면(뒤로 가기 등)에서 다른 글을 저장: 처음 글을 덮어쓰지 않고 새 글로
    await A.goto(B + '/write?cat=' + DIARY);
    const t10 = await A.evaluate(async () => {
      const f = document.getElementById('write-form');
      const fd = new FormData(f); fd.set('title', '십분 규칙 1화'); fd.set('content', '<p>1화</p>');
      return new URL((await fetch(f.action, { method: 'POST', body: fd })).url).searchParams.get('id');
    });
    d1(`UPDATE posts SET updated_at = datetime(updated_at, '-11 minutes') WHERE id = ${t10}`);
    const t10b = await A.evaluate(async () => {
      const f = document.getElementById('write-form');
      const fd = new FormData(f); fd.set('title', '십분 규칙 2화'); fd.set('content', '<p>2화</p>');
      return new URL((await fetch(f.action, { method: 'POST', body: fd })).url).searchParams.get('id');
    });
    const t10rows = JSON.parse(d1("SELECT id, title FROM posts WHERE title LIKE '십분 규칙%' ORDER BY id"))[0].results;
    check('저장한 지 10분 지난 새 글 화면에서 다시 저장 → 처음 글은 그대로, 새 글이 생김', t10rows.length === 2 && t10rows[0].title === '십분 규칙 1화' && String(t10rows[1].id) === t10b && t10b !== t10, JSON.stringify(t10rows));
    // 그 뒤 같은 화면에서 또 저장하면(10분 안) 방금 만든 새 글을 고침
    await A.evaluate(async () => {
      const f = document.getElementById('write-form');
      const fd = new FormData(f); fd.set('title', '십분 규칙 2화 (고침)'); fd.set('content', '<p>2화</p>');
      await fetch(f.action, { method: 'POST', body: fd });
    });
    const t10rows2 = JSON.parse(d1("SELECT id, title FROM posts WHERE title LIKE '십분 규칙%' ORDER BY id"))[0].results;
    check('…그 뒤 10분 안에 다시 저장하면 방금 만든 글을 고침', t10rows2.length === 2 && t10rows2[1].title.endsWith('(고침)') && t10rows2[0].title === '십분 규칙 1화', JSON.stringify(t10rows2));
    d1("DELETE FROM posts WHERE title LIKE '십분 규칙%'");
    // 제목만 고치고 다른 곳으로 가려 하면 물음 (본문은 편집기가 따로 물음)
    await A.goto(B + `/write?id=${gameId}`);
    await A.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
    // (먼저 아무것도 고치지 않은 화면에서는 묻지 않는지 — 이 시험이 엉뚱한 이유로 통과하지 않게)
    let cleanAsk = '';
    const onClean = (d) => { cleanAsk = d.type(); d.dismiss(); };
    A.on('dialog', onClean);
    await Promise.all([A.waitForNavigation({ timeout: 8000 }).catch(() => {}), A.click('.gnb a >> nth=0')]); // (물음이 떠서 못 떠나면 아래 확인에서 실패로 남음)
    A.off('dialog', onClean);
    check('글쓰기 화면에서 아무것도 안 고쳤으면 떠날 때 묻지 않음', cleanAsk === '' && new URL(A.url()).pathname !== '/write', `${cleanAsk} ${A.url()}`);
    await A.goto(B + `/write?id=${gameId}`);
    await A.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
    await A.fill('input[name=title]', (await A.inputValue('input[name=title]')) + ' ');
    let leaveAsk = '';
    A.once('dialog', (d) => { leaveAsk = d.type(); d.dismiss(); });
    await A.click('.gnb a >> nth=0');
    await A.waitForTimeout(500);
    check('글쓰기 화면에서 제목만 고치고 떠나려 하면 "나가시겠습니까?"로 물음 (취소하면 그대로)', leaveAsk === 'beforeunload' && new URL(A.url()).pathname === '/write', `${leaveAsk} ${A.url()}`);
    await A.evaluate(() => { const t = document.querySelector('input[name=title]'); t.value = t.value.trim(); });
    // 예전에 버린 임시 저장본이 남아 있는 글을 제목만 고쳐 저장: 임시 저장 자리에는 "지금 보내는 본문"이 들어감
    // (버린 본문이 남아 있다가 로그인이 끊긴 뒤 "저장하지 못한 글"로 되살아나 진짜 글을 덮어쓰지 않게)
    {
      await A.goto(B + `/write?id=${gameId}`);
      await A.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
      const kept = await A.evaluate((id) => {
        const key = 'site-draft-' + id + '-draft';
        const real = tinymce.get('editor-area').getContent();
        localStorage.setItem(key, '<p>예전에 버린 본문</p>'); localStorage.setItem('site-draft-' + id + '-time', String(Date.now()));
        document.addEventListener('submit', (e) => e.preventDefault()); // (편집기의 저장 처리만 돌리고 실제로 보내지는 않음)
        const t = document.querySelector('input[name=title]'); t.value += ' ';
        document.getElementById('write-form').requestSubmit();
        return [localStorage.getItem(key) === real, real.length > 0, localStorage.getItem(key)];
      }, gameId);
      check('제목만 고쳐 저장해도 임시 저장 자리에는 지금 본문이 들어감 (예전에 버린 본문이 남지 않음)', kept[0] && kept[1], String(kept[2]).slice(0, 60));
      await A.evaluate((id) => { localStorage.removeItem('site-draft-' + id + '-draft'); localStorage.removeItem('site-draft-' + id + '-time'); localStorage.removeItem('site-draft-' + id + '-fields'); sessionStorage.removeItem('draft-pending'); tinymce.get('editor-area').setDirty(false); }, gameId);
      await A.goto(B + '/list');
    }
    // 휴대폰 너비: 편집기 도구 막대는 맨 위 메뉴 줄(56px) 아래에 붙음
    {
      const mob = await b.newContext({ viewport: { width: 390, height: 800 }, userAgent: UA });
      await mob.addCookies((await A.context().cookies()).filter((x) => x.name === 'site_s'));
      const M = await mob.newPage();
      await M.goto(B + '/write?cat=' + DIARY);
      await M.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
      check('휴대폰 너비: 편집기 도구 막대가 맨 위 메뉴 줄 아래(56px)에 붙음', (await M.evaluate(() => tinymce.get('editor-area').options.get('toolbar_sticky_offset'))) === 56);
      await mob.close();
    }
    // 새 글 저장 → 그 글을 지움 → 뒤로 가기로 예전 화면에서 다시 저장: 새 글이 하나 생기고, 다른 글은 건드리지 않음
    await A.goto(B + '/write?cat=' + DIARY);
    const otherBefore = JSON.parse(d1(`SELECT title, content FROM posts WHERE id = ${gameId}`))[0].results[0];
    const [firstId, resubId] = await A.evaluate(async () => {
      const f = document.getElementById('write-form');
      const fd = new FormData(f); fd.set('title', '지웠다가 다시 저장'); fd.set('content', '<p>한 번</p>');
      const first = new URL((await fetch(f.action, { method: 'POST', body: fd })).url).searchParams.get('id');
      const del = new FormData(); del.append('csrf', fd.get('csrf')); del.append('id', first);
      await fetch('/delete', { method: 'POST', body: del });
      const again = new URL((await fetch(f.action, { method: 'POST', body: fd })).url).searchParams.get('id');
      return [first, again];
    });
    const otherAfter = JSON.parse(d1(`SELECT title, content FROM posts WHERE id = ${gameId}`))[0].results[0];
    const re = JSON.parse(d1("SELECT id FROM posts WHERE title = '지웠다가 다시 저장'"))[0].results;
    check('지운 글의 예전 화면에서 다시 저장 → 새 글로, 다른 글은 그대로', re.length === 1 && String(re[0].id) === resubId && resubId !== firstId &&
      JSON.stringify(otherBefore) === JSON.stringify(otherAfter), `${firstId} ${resubId} ${JSON.stringify(re)}`);
    d1("DELETE FROM posts WHERE title = '지웠다가 다시 저장'");
  }
  check('프로필 저장 뒤 되살리기용 입력은 지워짐', await A.evaluate(() => localStorage.getItem('unsaved-profile') === null && sessionStorage.getItem('draft-pending') === null));
  // 프로필·설정을 고치는 동안 로그인이 끊겨도, 다시 로그인하면 고치던 내용이 되살아남 (글쓰기와 같음)
  {
    const dc = await b.newContext({ userAgent: UA }); const D = await dc.newPage();
    const relogin = async () => { await dc.clearCookies(); };
    await D.goto(B + '/login'); await D.fill('input[name=password]', PW); await Promise.all([D.waitForNavigation(), D.click('button[type=submit]')]);
    await D.goto(B + '/about/edit');
    await D.fill('[data-f=nickname]', '끊긴닉'); await D.fill('[data-tag-input]', '되살린키워드'); await D.click('[data-tag-add]');
    await D.click('[data-add=records]'); await D.locator('[data-list=records] .pe-row').last().locator('[data-f=title]').fill('되살린 기록');
    await relogin();
    await Promise.all([D.waitForNavigation(), D.click('#profile-form .actions button[type=submit]')]);
    await D.fill('input[name=password]', PW); await Promise.all([D.waitForNavigation(), D.click('button[type=submit]')]);
    const tagsNow = await D.locator('[data-tags] li').evaluateAll((l) => l.map((x) => x.dataset.k));
    check('프로필: 로그인이 끊긴 채 저장 → 다시 로그인하면 고치던 내용이 되살아남', new URL(D.url()).pathname === '/about/edit' &&
      (await D.inputValue('[data-f=nickname]')) === '끊긴닉' && tagsNow.includes('되살린키워드') && tagsNow.includes('RPG') &&
      (await D.locator('[data-list=records] [data-f=title]').evaluateAll((l) => l.map((x) => x.value))).includes('되살린 기록') &&
      (await D.locator('#profile-form .notice').count()) === 1, D.url());
    await D.goto(B + '/settings');
    await D.fill('input[name=site_desc]', '끊긴 사이에 고친 설명');
    await D.click('#tab-category'); await D.click('#cat-add'); await D.locator('#cat-list .cat-row').last().locator('.cat-name').fill('되살린 카테고리');
    const catsBefore = await D.locator('#cat-list .cat-row').count();
    await relogin();
    await Promise.all([D.waitForNavigation(), D.click('[data-save-actions] button[type=submit]')]);
    await D.fill('input[name=password]', PW); await Promise.all([D.waitForNavigation(), D.click('button[type=submit]')]);
    check('설정: 로그인이 끊긴 채 저장 → 다시 로그인하면 고치던 내용(카테고리 포함)이 되살아남', new URL(D.url()).pathname === '/settings' &&
      (await D.inputValue('input[name=site_desc]')) === '끊긴 사이에 고친 설명' && (await D.locator('#cat-list .cat-row').count()) === catsBefore &&
      (await D.locator('#cat-list .cat-name').evaluateAll((l) => l.map((x) => x.value))).includes('되살린 카테고리') && (await D.locator('#settings-form .notice').count()) === 1, D.url());
    await dc.close();
  }
  await V.goto(B + '/list');
  check('방문자: 프로필 메뉴 표시', await V.locator('.profile-link').count() === 1);
  await V.goto(B + '/about');
  check('방문자: 프로필 페이지에 편집 버튼 없음', (await V.locator('.pf-name').count()) === 1 && await V.locator('a[href="/about/edit"]').count() === 0);
  await A.goto(B + '/home/edit');
  await A.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
  await A.evaluate(() => tinymce.get('editor-area').setContent('<h2>어서 오세요</h2><p>#https://youtu.be/dQw4w9WgXcQ</p>'));
  await Promise.all([A.waitForNavigation(), A.click('.write-bar button[type=submit]')]);
  await V.goto(B + '/');
  check('첫 페이지 내용 + 유튜브 넣기', (await V.content()).includes('어서 오세요') && await V.locator('iframe[src*="youtube-nocookie.com/embed/dQw4w9WgXcQ"]').count() === 1);
  await A.goto(B + '/settings#design');
  await A.click('#sub-favicon');
  await A.setInputFiles('[data-fav-file]', FX('clean.png'));
  await A.waitForFunction(() => /업로드했습니다/.test(document.querySelector('[data-fav-status]').textContent), null, { timeout: 10000 });
  await Promise.all([A.waitForNavigation(), A.click('[data-save-actions] button[type=submit]')]);
  await V.goto(B + '/');
  check('파비콘 적용', /\/uploads\/.+\.png/.test(await V.getAttribute('link[rel=icon]', 'href')));

  // ---------- 9. 작품 정보 편집 (이름 바꾸기) ----------
  // (이름을 바꾸면 회차들의 "같은 화면 다시 저장" 표시도 지움: 예전 새 글 화면에서 다시 저장해도 옛 작품명으로 덮어쓰지 않게)
  d1(`UPDATE posts SET submit_tok = 'zz-test-' || id WHERE category = '${NOVEL}' AND series = '은빛 도서관'`);
  await A.goto(B + `/series/edit?cat=${NOVEL}&series=` + encodeURIComponent('은빛 도서관'));
  await A.fill('input[name=name]', '은빛 도서관의 사서'); await A.selectOption('select[name=status]', '완결');
  await Promise.all([A.waitForNavigation(), A.click('#series-form button[type=submit]')]);
  check('작품명 바꾸기 → 모든 회차 반영·완결 표시', (await A.content()).includes('은빛 도서관의 사서') && (await A.content()).includes('완결') && await A.locator('.nv-toc li').count() === 2);
  const leftTok = JSON.parse(d1(`SELECT COUNT(*) AS n FROM posts WHERE submit_tok LIKE 'zz-test-%'`))[0].results[0].n;
  check('작품명 바꾸기 → 회차들의 "같은 화면 다시 저장" 표시도 지움', leftTok === 0, String(leftTok));


  // ---------- 9-2. 작품명 합치기: 이미 있는 작품명이면 확인을 받고, 합치면 원래 작품 정보 유지 ----------
  await write(NOVEL, { title: '외전 1화', series: '외전' }, '<p>외전 이야기</p>');
  await A.goto(B + `/series/edit?cat=${NOVEL}&series=` + encodeURIComponent('외전'));
  await A.fill('textarea[name=synopsis]', '외전 줄거리');
  await Promise.all([A.waitForNavigation(), A.click('#series-form button[type=submit]')]);
  await A.goto(B + `/series/edit?cat=${NOVEL}&series=` + encodeURIComponent('외전'));
  await A.fill('input[name=name]', '은빛 도서관의 사서');
  await Promise.all([A.waitForNavigation(), A.click('#series-form button[type=submit]')]);
  check('작품명 합치기: 이미 있는 작품이면 확인 요청', (await A.content()).includes('작품이 이미 있습니다') && await A.locator('input[name=merge]').count() === 1);
  // 확인 화면에서 합치기에 체크한 채 이름을 또 다른 작품으로 바꿔 보내면: 확인 없이 그 작품과 합치지 않고 다시 물음
  const otherId = await write(NOVEL, { title: '다른 작품 1화', series: '다른 작품' }, '<p>다른 이야기</p>');
  await A.goto(B + `/series/edit?cat=${NOVEL}&series=` + encodeURIComponent('외전'));
  await A.fill('input[name=name]', '은빛 도서관의 사서');
  await Promise.all([A.waitForNavigation(), A.click('#series-form button[type=submit]')]);
  await A.check('input[name=merge]');
  await A.fill('input[name=name]', '다른 작품');
  await Promise.all([A.waitForNavigation(), A.click('#series-form button[type=submit]')]);
  const reask = (await A.content()).includes('「다른 작품」 작품이 이미 있습니다');
  const notMerged = JSON.parse(d1("SELECT COUNT(*) AS n FROM posts WHERE series = '외전'"))[0].results[0].n;
  check('작품명 합치기: 확인 뒤 이름을 다른 작품으로 바꿔 보내면 다시 물음 (확인 없이 합치지 않음)', reask && notMerged === 1, `${reask} ${notMerged}`);
  await A.goto(B + '/settings');
  await A.evaluate(async (id) => { const fd = new FormData(); fd.append('csrf', document.querySelector('input[name=csrf]').value); fd.append('id', id); await fetch('/delete', { method: 'POST', body: fd }); }, String(otherId));
  await A.goto(B + `/series/edit?cat=${NOVEL}&series=` + encodeURIComponent('외전'));
  await A.fill('input[name=name]', '은빛 도서관의 사서');
  await Promise.all([A.waitForNavigation(), A.click('#series-form button[type=submit]')]);
  await A.check('input[name=merge]');
  await Promise.all([A.waitForNavigation(), A.click('#series-form button[type=submit]')]);
  check('작품명 합치기: 회차는 모이고 원래 작품 정보(완결) 유지', await A.locator('.nv-toc li').count() === 3 && (await text(A, '.nv-hero-meta .nv-status')) === '완결' && !(await A.content()).includes('외전 줄거리'));

  // ---------- 9-3. 소설 목차 페이지 나누기 (30화씩). 시험 작품은 여기서만 만들고 끝나면 지움 ----------
  {
    const SPECIAL = `A&B #1 "큰" '작은' 한글 100%`;
    const q1 = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const cols = '(category, title, content, is_private, created_at, updated_at, series, episode, char_count)';
    const make = (name, n, priv = '0') => `INSERT INTO posts ${cols} WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ${n})
      SELECT ${q1(NOVEL)}, i || '화', '<p>x</p>', ${priv}, '2026-01-01 00:00:00', '2026-01-01 00:00:00', ${q1(name)}, i, 1000 FROM k;`;
    // 번호 없음·겹침·작성 시각 같음이 섞인 작품: 넣는 순서(id)를 화수·시각 순서와 어긋나게
    const odd = Array.from({ length: 65 }, (_, i) => { const m = (i * 37) % 65; return [m < 8 ? null : Math.floor(m / 3), `2026-01-0${1 + (m % 3 === 0 ? 1 : 0)} 00:00:00`]; });
    d1([30, 31, 60, 61].map((n) => make('쪽 시험 ' + n, n)).join('') + make('쪽 비공개', 45, 'i <= 5') + make(SPECIAL, 31) + make('쪽 많음', 200)
      + `INSERT INTO posts ${cols} VALUES ` + odd.map(([ep, at], i) => `(${q1(NOVEL)}, '뒤섞임 ${i}', '<p>x</p>', 0, '${at}', '${at}', '쪽 뒤섞임', ${ep}, 1000)`).join(',') + ';');
    const rows = JSON.parse(d1(`SELECT id, series, episode, created_at, is_private FROM posts WHERE series LIKE '쪽 %' OR series = ${q1(SPECIAL)} ORDER BY id`))[0].results;
    const idOf = (name, ep) => rows.find((x) => x.series === name && x.episode === ep).id;
    const url = (name, pg) => `/?cat=${NOVEL}&series=${encodeURIComponent(name)}` + (pg === undefined ? '' : `&page=${pg}`);
    const get = async (P, u) => (await P.request.get(B + u, { headers: { 'CF-Connecting-IP': '198.51.100.77' } })).text();
    const listed = (html) => [...html.matchAll(/data-ep="(\d+)"/g)].map((m) => Number(m[1]));
    const onPage = (html) => ((html.match(/<nav class="paging nv-paging"[\s\S]*?<\/nav>/) || [''])[0].match(/class="on">(\d+)</) || [])[1] || '없음';
    const epsAttr = (html) => ((html.match(/data-eps="([^"]*)"/) || [])[1] || '').split(',').filter(Boolean).map(Number);
    const tocHref = (html) => ((html.match(/class="nv-toc-btn" href="([^"]*)"/) || [])[1] || '').replace(/&amp;/g, '&');
    const crumbHref = (html) => ((html.match(/ › <a href="([^"]*)"/) || [])[1] || '').replace(/&amp;/g, '&');

    for (const [n, want] of [[30, [30]], [31, [30, 1]], [60, [30, 30]], [61, [30, 30, 1]]]) {
      const name = '쪽 시험 ' + n;
      const got = [];
      for (let p = 1; p <= want.length; p++) got.push(await get(V, url(name, p)));
      const all = got.flatMap(listed);
      const wantIds = rows.filter((x) => x.series === name).sort((a, b) => a.episode - b.episode).map((x) => x.id);
      const pager = got[0].includes('nv-paging');
      check(`소설 목차 ${n}화: ${want.join('+')}줄로 나뉘고 빠지거나 겹치는 화가 없음${n === 30 ? ' (페이저 없음)' : ''}`,
        got.map((x) => listed(x).length).join() === want.join() && all.join() === wantIds.join() && pager === (n > 30)
        && got.every((x) => x.includes(`총 ${n}화 · 공백 포함 ${(n * 1000).toLocaleString('ko-KR')}자`) && x.includes(`href="/post?id=${wantIds[0]}">처음부터 읽기`)),
        got.map((x) => listed(x).length).join('+'));
    }

    const bad = [];
    for (const [v, want] of [['0', '1'], ['-1', '1'], ['abc', '1'], ['', '1'], ['99', '3'], ['2', '2']]) {
      const g = onPage(await get(V, url('쪽 시험 61', v)));
      if (g !== want) bad.push(`${v || '빈 값'}→${g}`);
    }
    check('소설 목차: 페이지 값 0·-1·abc·빈 값은 1페이지, 99는 마지막 페이지', bad.length === 0, bad.join(' '));

    const pagerOf = async (pg) => { await V.goto(B + url('쪽 많음', pg)); return V.$$eval('.nv-paging a', (x) => x.map((e) => (e.classList.contains('on') ? `[${e.textContent}]` : e.textContent)).join(' ')); };
    const pagers = [await pagerOf(), await pagerOf(4), await pagerOf(7)];
    check('소설 목차: 번호는 5개씩, 처음·끝에서는 이전·다음이 없음',
      pagers.join(' / ') === '[1] 2 3 4 5 다음 › / ‹ 이전 2 3 [4] 5 6 다음 › / ‹ 이전 3 4 5 6 [7]', pagers.join(' / '));

    // 이어서 읽기: 2페이지 회차(45화)를 읽은 뒤
    const LONG = '쪽 시험 61', key = `nv:${NOVEL}|${LONG}`, e45 = idOf(LONG, 45);
    await V.goto(B + '/post?id=' + e45);
    const state = async (pg) => { await V.goto(B + url(LONG, pg)); return V.evaluate(() => { const b = document.querySelector('[data-continue]'); return [b.hidden ? '숨김' : b.getAttribute('href'), [...document.querySelectorAll('.nv-toc a')].filter((a) => a.querySelector('.nv-m-last').textContent === '읽던 곳' && a.classList.contains('last-read')).map((a) => a.dataset.ep).join()]; }); };
    const c1 = await state(), c2 = await state(2);
    await V.evaluate(([k, id]) => localStorage.setItem(k, JSON.stringify({ id, title: '지워진 화' })), [key, '99999999']);
    const c3 = await state();
    await V.evaluate((k) => localStorage.removeItem(k), key);
    check('소설 이어서 읽기: 다른 페이지 회차여도 뜨고, 「읽던 곳」은 그 회차가 있는 페이지에서만, 지워진 회차면 안 뜸',
      c1.join('|') === `/post?id=${e45}|` && c2.join('|') === `/post?id=${e45}|${e45}` && c3.join('|') === '숨김|', JSON.stringify([c1, c2, c3]));

    // 회차 안 「목차」·맨 위 작품명 → 그 화가 있는 페이지
    const links = [];
    for (const ep of [1, 30, 31, 45, 60, 61]) {
      const id = idOf(LONG, ep), html = await get(V, '/post?id=' + id);
      const href = tocHref(html), want = url(LONG, ep > 60 ? 3 : ep > 30 ? 2 : undefined);
      if (href !== want || crumbHref(html) !== want || !listed(await get(V, href || '/')).includes(id)) links.push(`${ep}화→${href}`);
    }
    check('소설 회차: 「목차」와 맨 위 작품명이 그 화가 있는 페이지로 (1·30·31·45·60·61화)', links.length === 0, links.join(' '));

    // 앞쪽 1~5화가 비공개: 33화는 방문자에게 28번째(1페이지), 관리자에게 33번째(2페이지)
    {
      const P = '쪽 비공개', id = idOf(P, 33), secret = rows.filter((x) => x.series === P && x.is_private).map((x) => x.id);
      const vh = tocHref(await get(V, '/post?id=' + id)), ah = tocHref(await get(A, '/post?id=' + id));
      const v1 = await get(V, url(P)), v2 = await get(V, url(P, 2)), a1 = await get(A, url(P)), a2 = await get(A, url(P, 2));
      const leak = secret.filter((s) => [v1, v2].some((x) => epsAttr(x).includes(s) || new RegExp(`(post\\?id=|data-ep=")${s}\\b`).test(x)));
      check('소설 목차: 비공개 회차가 섞이면 방문자·관리자 페이지가 각각 맞고, 방문자 화면에 비공개 회차 번호가 없음',
        vh === url(P) && ah === url(P, 2) && listed(v1).includes(id) && listed(a2).includes(id)
        && [v1, v2, a1, a2].map((x) => listed(x).length).join() === '30,10,30,15' && epsAttr(v1).length === 40 && epsAttr(a1).length === 45 && leak.length === 0,
        JSON.stringify([vh.slice(-7), ah.slice(-7), [v1, v2, a1, a2].map((x) => listed(x).length), epsAttr(v1).length, epsAttr(a1).length, leak]));
    }

    // 번호 없음·겹침·같은 시각
    {
      const O = '쪽 뒤섞임';
      const want = rows.filter((x) => x.series === O).sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0) || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0) || a.id - b.id).map((x) => x.id);
      const pagesHtml = [await get(V, url(O)), await get(V, url(O, 2)), await get(V, url(O, 3))];
      const wrong = [];
      for (const [i, id] of want.entries()) {
        const p = Math.floor(i / 30) + 1;
        if (tocHref(await get(V, '/post?id=' + id)) !== url(O, p > 1 ? p : undefined)) wrong.push(id);
      }
      check('소설 목차: 번호가 없거나 겹치거나 작성 시각이 같아도 순서와 「목차」가 가는 페이지가 맞음 (65화 모두)',
        pagesHtml.flatMap(listed).join() === want.join() && wrong.length === 0, `어긋난 화 ${wrong.length}`);
    }

    // 작품명에 특수 문자
    await V.goto(B + url(SPECIAL));
    const nextA = V.locator('.nv-paging a.next');
    if (await nextA.count()) await Promise.all([V.waitForNavigation(), nextA.click()]);
    const sp = await V.evaluate(() => [document.querySelector('.nv-hero h1').textContent, document.querySelectorAll('.nv-toc a').length, (document.querySelector('.nv-paging a.on') || {}).textContent, (document.querySelector('.nv-paging a.prev') || { getAttribute: () => '' }).getAttribute('href')]);
    check('소설 목차: 작품명에 & # 따옴표 % 한글이 있어도 페이저로 넘어가고, 1페이지 주소에는 page 가 없음', sp[0] === SPECIAL && sp[1] === 1 && sp[2] === '2' && sp[3] === url(SPECIAL), JSON.stringify(sp));

    // 모양: 동그라미 배경 없음·포인트 색 (라이트·다크), 375px 에서 옆으로 넘치지 않음. 글 목록 페이저는 그대로
    {
      const look = [];
      for (const colorScheme of ['light', 'dark']) {
        const mc = await b.newContext({ viewport: { width: 375, height: 812 }, userAgent: UA, colorScheme }); const M = await mc.newPage(); watch(M, 'toc-' + colorScheme);
        await M.goto(B + url('쪽 많음', 4));
        look.push(await M.evaluate(() => {
          const on = document.querySelector('.nv-paging a.on'); if (!on) return '페이저 없음';
          const s = getComputedStyle(on), t = document.createElement('i'); t.style.color = 'var(--accent)'; on.parentNode.appendChild(t);
          return [s.backgroundColor === 'rgba(0, 0, 0, 0)', s.color === getComputedStyle(t).color, Number(s.fontWeight) >= 700, document.documentElement.scrollWidth <= innerWidth].join();
        }));
        await M.goto(B + '/list');
        look.push(await M.evaluate(() => { const on = document.querySelector('.paging a.on'); return on ? String(getComputedStyle(on).backgroundColor !== 'rgba(0, 0, 0, 0)') : '글 목록 페이저 없음'; }));
        await mc.close();
      }
      check('소설 목차 페이저 모양: 배경 없이 굵은 포인트 색 (라이트·다크), 375px 에서 넘치지 않음, 글 목록 페이저는 그대로', look.join(' ') === 'true,true,true,true true true,true,true,true true', look.join(' '));
    }

    d1(`DELETE FROM posts WHERE series LIKE '쪽 %' OR series = ${q1(SPECIAL)}; DELETE FROM settings WHERE k = 'post_counts'`);
    await V.goto(B + '/');
  }

  // ---------- 9-4. 헤더 이미지·헤더 높이 ----------
  {
    const setHd = (o) => d1("DELETE FROM settings WHERE k LIKE 'header_%';" + (Object.keys(o).length ? ` INSERT INTO settings (k, v) VALUES ${Object.entries(o).map(([k, v]) => `('header_${k}', '${v}')`).join(', ')}` : ''));
    const step = async (name, fn) => { try { const [ok, detail] = await fn(); check(name, ok, detail); } catch (e) { check(name, false, String(e.message).split('\n')[0]); } };
    const png = async (w, h, color) => Buffer.from(await V.evaluate(([w, h, color]) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, w, h); return c.toDataURL('image/png').split(',')[1];
    }, [w, h, color]), 'base64');
    const hc = await b.newContext({ viewport: { width: 1300, height: 900 }, userAgent: UA }); const H = await hc.newPage(); watch(H, 'header');
    // 지금 보이는 헤더: 그림(그림·장식·없음), 높이, 이름 색이 흰색인지
    const look = async (mode, w = 1300) => {
      await H.setViewportSize({ width: w, height: 900 });
      await H.emulateMedia({ colorScheme: mode });
      await H.goto(B + '/list', { waitUntil: 'load' });
      return H.evaluate(async () => {
        const seen = (e) => e.getClientRects().length > 0;
        const boxes = [...document.querySelectorAll('.site-banner')].filter(seen);
        const imgs = [...boxes[0].querySelectorAll('img')].filter(seen);
        await Promise.all(imgs.map((i) => i.decode().catch(() => {})));
        return { n: boxes.length, img: imgs.map((i) => new URL(i.src).pathname).join(), h: Math.round(boxes[0].getBoundingClientRect().height),
          white: getComputedStyle(boxes[0].querySelector('.site-title span')).color === 'rgb(255, 255, 255)', dark: getComputedStyle(document.body).backgroundColor };
      });
    };
    const CL = '/assets/header/transparent.png', CD = '/assets/header/dark.png';

    await step('헤더: 설정을 건드리지 않은 사이트는 모서리 장식 그대로, 높이 PC 180·휴대폰 110', async () => {
      setHd({});
      const r = [await look('light'), await look('dark'), await look('light', 390)];
      const html = await (await V.request.get(B + '/list')).text();
      return [r.map((x) => x.img + x.h).join() === [CL + 180, CD + 180, CL + 110].join() && /<div class="site-banner[^"]*">/.test(html), JSON.stringify(r)];
    });
    await step('헤더: 그림 없이 높이를 비워도 PC 180·휴대폰 110, 장식을 껐으면 비어 있음', async () => {
      setHd({ h_pc: '', h_m: '', corner: '0' });
      const r = [await look('light'), await look('dark'), await look('light', 390)];
      return [r.map((x) => x.img + x.h).join() === '180,180,110', JSON.stringify(r)];
    });

    // 설정 화면에서 실제로 올리고 저장
    let IA = '', IB = '';
    A.setDefaultTimeout(8000);
    await step('헤더 이미지: 설정에서 라이트·다크 그림을 올려 저장하면 방문자에게 보임', async () => {
      setHd({});
      await A.goto(B + '/settings#design');
      await A.click('#sub-header');
      const ups = A.locator('[data-hd-up]');
      const put = async (i, buffer) => {
        await ups.nth(i).locator('[data-hd-file]').setInputFiles({ name: 'h.png', mimeType: 'image/png', buffer });
        await A.waitForFunction((i) => /업로드했습니다/.test(document.querySelectorAll('[data-hd-status]')[i].textContent), i);
      };
      const boxHidden = await A.locator('[data-hd-dark-box]').isHidden();
      await put(0, await png(1200, 400, '#c03030'));
      await A.check('[data-hd-dark-on]');
      await put(1, await png(1200, 400, '#3030c0'));
      const h0 = [await A.inputValue('input[name=header_h_pc]'), await A.inputValue('input[name=header_h_m]')].join();
      await Promise.all([A.waitForNavigation(), A.click('[data-save-actions] button[type=submit]')]);
      const s = Object.fromEntries(JSON.parse(d1("SELECT k, v FROM settings WHERE k LIKE 'header_%'"))[0].results.map((x) => [x.k, x.v]));
      IA = s.header_image; IB = s.header_image_dark;
      const got = [(await V.request.get(B + IA)).status(), (await V.request.get(B + IB)).status()];
      const l = await look('light'), d = await look('dark');
      return [boxHidden && h0 === '180,110' && IA !== IB && got.join() === '200,200' && l.img === IA && d.img === IB && l.h === 180 && l.white && d.white, JSON.stringify([h0, got, l, d])];
    });

    // 다크용을 꺼 두면 그 그림은 방문자에게 안 보이고 관리자에게만 보임. 서버 보관본(1시간)과 섞이지 않게 아직 아무도 안 본 새 그림으로 봄
    await step('헤더 이미지: 꺼 둔 다크용 그림은 방문자에게 404, 켜면 200 (관리자는 늘 보임, 안내문 표시)', async () => {
      const hint = await A.evaluate(() => document.getElementById('header-image').textContent.includes('움직이는 이미지(움짤, GIF)는 재생되지 않습니다.'));
      const csrf = await A.getAttribute('input[name=csrf]', 'value');
      const up = await A.request.post(B + '/upload', { headers: { 'X-CSRF-Token': csrf }, multipart: { file: { name: 'd.png', mimeType: 'image/png', buffer: await png(300, 100, '#208080') } } });
      const D = (await up.json()).location, st = [];
      for (const on of [null, '0', '1']) {
        setHd({ image: IA, image_dark: D, ...(on === null ? {} : { dark_on: on }) });
        st.push((await A.request.get(B + D)).status(), (await V.request.get(B + D)).status());
      }
      return [hint && st.join() === '200,404,200,404,200,200', JSON.stringify([hint, st])];
    });

    const NO = '/uploads/2026/01/01000000_0000000000.png';
    const X = IA || NO, Y = IB || NO.replace('01000000', '02000000');
    for (const [name, o, l, d, lw, dw] of [
      ['다른 이미지 쓰기를 끄면 다크용을 올렸어도 둘 다 A', { image: X, image_dark: Y, dark_on: '0' }, X, X, true, true],
      ['켰지만 다크용이 비면 라이트 A·다크 장식', { image: X, dark_on: '1' }, X, CD, true, false],
      ['켜고 다크용만 올리면 라이트 장식·다크 B', { image_dark: Y, dark_on: '1' }, CL, Y, false, true],
      ['다크용이 비고 장식을 껐으면 다크는 비어 있음', { image: X, dark_on: '1', corner: '0' }, X, '', true, false],
      ['원본 크기면 이름 색은 그대로', { image: X, fit: 'orig' }, X, X, false, false],
    ]) {
      await step(`헤더 이미지: ${name}`, async () => {
        setHd(o);
        const a = await look('light'), z = await look('dark');
        // 화면의 다크 모드 버튼으로 바꿔도 같음
        await H.emulateMedia({ colorScheme: 'light' });
        await H.evaluate(() => localStorage.setItem('theme', 'dark'));
        const t = await look('light');
        await H.evaluate(() => localStorage.removeItem('theme'));
        return [a.n === 1 && z.n === 1 && a.img === l && z.img === d && t.img === d && a.white === lw && z.white === dw && t.white === dw && a.dark !== z.dark, JSON.stringify([a, z, t])];
      });
    }

    await step('헤더 높이: 그림이 있고 비우면 그림 비율대로, 장식이 나오는 모드는 기본 높이', async () => {
      setHd({ image: X, dark_on: '1', h_pc: '', h_m: '' });
      const r = [await look('light'), await look('light', 390), await look('dark'), await look('dark', 390)].map((x) => x.h);
      setHd({ image: X, h_pc: '300', h_m: '90' });
      const f = [await look('light'), await look('light', 390)].map((x) => x.h);
      return [r.join() === '433,130,180,110' && f.join() === '300,90', JSON.stringify([r, f])];
    });

    // 낮은 헤더: 장식·큰 원본 그림이 본문을 덮거나 클릭을 가로채지 않음
    for (const [name, o] of [['모서리 장식', {}], ['원본 크기의 큰 그림', { image: X, fit: 'orig' }]]) {
      await step(`헤더 높이 20px: ${name}이 헤더 밖으로 나가지 않음`, async () => {
        setHd({ ...o, h_pc: '20', h_m: '20' });
        const out = [];
        for (const w of [1300, 390]) {
          const r = await look('light', w);
          const over = await H.evaluate(() => [25, 60, 95].some((y) => { const e = document.elementFromPoint(30, y); return !!e && !!e.closest('.site-banner'); }));
          out.push([r.h, over, !!r.img]);
        }
        return [out.every(([h, over, img]) => h === 20 && !over && img), JSON.stringify(out)];
      });
    }

    await step('헤더 높이: 범위 밖이거나 숫자가 아니면 서버도 저장하지 않음', async () => {
      setHd({ h_pc: '200', h_m: '100' });
      const out = [];
      for (const v of ['19', '1001', 'abc', '-50', '20.5', '100;color:red']) {
        await A.goto(B + '/settings#design');
        out.push(await A.evaluate(async (v) => {
          const f = new FormData(document.getElementById('settings-form')); f.set('header_h_pc', v);
          return (await (await fetch('/settings', { method: 'POST', body: f })).text()).includes('헤더 높이는 20~1000');
        }, v));
      }
      const now = JSON.parse(d1("SELECT v FROM settings WHERE k = 'header_h_pc'"))[0].results[0].v;
      return [out.every(Boolean) && now === '200', JSON.stringify([out, now])];
    });

    await step('헤더 이미지: 로그인이 끊긴 채 저장해도 다시 로그인하면 올린 그림·설정이 되살아남', async () => {
      setHd({});
      const dc = await b.newContext({ userAgent: UA }); const D = await dc.newPage(); D.setDefaultTimeout(8000);
      try {
        const login = async () => { await D.fill('input[name=password]', PW); await Promise.all([D.waitForNavigation(), D.click('button[type=submit]')]); };
        await D.goto(B + '/login'); await login();
        await D.goto(B + '/settings#design'); await D.click('#sub-header');
        await D.locator('[data-hd-file]').first().setInputFiles({ name: 'h.png', mimeType: 'image/png', buffer: await png(300, 100, '#30a030') });
        await D.waitForFunction(() => /업로드했습니다/.test(document.querySelector('[data-hd-status]').textContent));
        await D.selectOption('[data-hd-fit]', 'orig'); await D.check('[data-hd-dark-on]');
        const v0 = await D.inputValue('input[name=header_image]');
        await dc.clearCookies();
        await Promise.all([D.waitForNavigation(), D.click('[data-save-actions] button[type=submit]')]);
        await login(); await D.waitForTimeout(300);
        const s = await D.evaluate(() => [document.querySelector('input[name=header_image]').value, !document.querySelector('[data-hd-preview]').hidden, document.querySelector('[data-hd-fit]').value, !document.querySelector('[data-hd-dark-box]').hidden, getComputedStyle(document.querySelector('[data-hd-pos-row]')).display]);
        return [v0 && s.join() === [v0, true, 'orig', true, 'none'].join(), JSON.stringify(s)];
      } finally { await dc.close(); }
    });

    A.setDefaultTimeout(30000);
    setHd({});
    await hc.close();
  }

  // ---------- 10. 글 삭제 ----------
  await A.goto(B + '/post?id=' + privId);
  A.once('dialog', (d) => d.accept());
  await Promise.all([A.waitForNavigation(), A.click('.admin-links .link-btn')]);
  r = await A.goto(B + '/post?id=' + privId);
  check('글 삭제', r.status() === 404);

  // ---------- 11. 다크 모드·모바일 ----------
  await V.goto(B + '/list'); await V.click('#theme-toggle');
  check('다크 모드 전환', (await V.getAttribute('html', 'data-theme')) === 'dark');
  const M = await (await b.newContext({ ...devices['iPhone 13'] })).newPage(); watch(M, 'mobile');
  await M.goto(B + '/list'); await M.click('#side-toggle');
  check('모바일 메뉴 서랍 열기', await M.evaluate(() => document.body.classList.contains('side-open')));

  // ---------- 12. 보안 동작 ----------
  const noCsrf = await A.request.post(B + '/settings', { form: { site_title: '해킹' } });
  check('CSRF 없는 설정 저장 거부', noCsrf.status() === 400);
  const visWrite = await V.request.get(B + '/write', { maxRedirects: 0 });
  check('방문자 글쓰기 → 로그인으로', visWrite.status() === 302 || visWrite.status() === 303);
  const visUpload = await V.request.post(B + '/upload', { multipart: { file: { name: 'a.jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync(FX('gps.jpg')) } } });
  check('방문자 업로드 거부', visUpload.status() === 403);
  const css = await V.request.get(B + '/assets/style.css');
  check('정적 파일: 캐시 규칙(_headers) 적용', css.status() === 200 && /max-age=2592000/.test(css.headers()['cache-control'] || ''));
  const hdr = await V.request.get(B + '/_headers');
  check('정적 파일 설정(_headers)은 밖에서 안 열림', hdr.status() === 404);
  const badCookie = await V.request.get(B + '/', { headers: { Cookie: 'site_s=%E0%A4%A' } });
  check('깨진 쿠키여도 정상', badCookie.status() === 200);


  // ---------- 12-1. 옮길 카테고리에 같은 이름 작품이 있으면 카테고리 삭제를 멈춤 (회차가 합쳐지고 한쪽 작품 정보가 사라지지 않게) ----------
  {
    const sName = JSON.parse(d1(`SELECT series FROM posts WHERE id = ${ep1}`))[0].results[0].series;
    const infoRows = () => JSON.parse(d1(`SELECT category, synopsis FROM series_info WHERE name = '${sName}' ORDER BY category`))[0].results.map((x) => x.category + ':' + x.synopsis).join(' | ');
    d1(`UPDATE posts SET series = '${sName}' WHERE title = '일기 1번'; INSERT INTO series_info (category, name, synopsis) VALUES ('${DIARY}', '${sName}', '일기 쪽 소개')`);
    const before = infoRows();
    await A.goto(B + '/settings#category');
    A.once('dialog', (d) => d.accept());
    await A.locator('.cat-row', { has: A.locator('.cat-name[value="연재 소설"]') }).locator('[data-act=del]').click();
    await A.selectOption('#move-to', { label: '일기' });
    await Promise.all([A.waitForNavigation(), A.click('[data-save-actions] button[type=submit]')]);
    const err = await A.$eval('.error', (e) => e.textContent).catch(() => '');
    const epCat = JSON.parse(d1(`SELECT category FROM posts WHERE id = ${ep1}`))[0].results[0].category;
    check('같은 이름 작품이 있는 카테고리로 옮기며 삭제 → 저장을 멈추고 작품 정보는 양쪽 다 그대로',
      err.includes(sName) && epCat === NOVEL && infoRows() === before && before.split(' | ').length === 2, `${err} / ${epCat} / ${infoRows()}`);
    d1(`UPDATE posts SET series = NULL WHERE title = '일기 1번'; DELETE FROM series_info WHERE category = '${DIARY}' AND name = '${sName}'`);
    const leave = (d) => d.accept(); // (저장 못 한 화면이라 떠날 때 묻는 창)
    A.on('dialog', leave); await A.goto(B + '/list'); A.off('dialog', leave);
    await A.evaluate(() => { localStorage.removeItem('unsaved-settings'); sessionStorage.removeItem('draft-pending'); });
  }

  // ---------- 12-2. 소설 카테고리를 지우면 옮겨진 글에 작품명이 붙지 않음 ----------
  await A.goto(B + '/settings#category');
  A.once('dialog', (d) => d.accept());
  await A.locator('.cat-row', { has: A.locator('.cat-name[value="연재 소설"]') }).locator('[data-act=del]').click();
  await A.selectOption('#move-to', { label: '일기' });
  await Promise.all([A.waitForNavigation(), A.click('[data-save-actions] button[type=submit]')]);
  check('소설 카테고리 삭제 → 회차가 일기로 이동', (await A.goto(B + '/post?id=' + ep1), (await text(A, '.post-head a.cat')) === '일기'));
  const labels = await (await A.goto(B + '/list?q=' + encodeURIComponent('화')), A.$$eval('.item-link .cat', (s) => s.map((x) => x.textContent.trim())));
  check('옮겨진 회차에 작품명이 붙지 않음', labels.length > 0 && labels.every((x) => !x.includes(' · ')), labels.join(' | '));
  const orphanInfo = d1("SELECT COUNT(*) AS n FROM series_info WHERE category NOT IN (SELECT json_extract(value, '$.key') FROM settings, json_each(settings.v) WHERE settings.k = 'categories')");
  const movedInfo = d1("SELECT COUNT(*) AS n FROM series_info WHERE name = '은빛 도서관의 사서'");
  check('카테고리 삭제 → 작품 정보도 함께 옮겨지고 고아로 남지 않음', /"n": 0/.test(orphanInfo) && /"n": 1/.test(movedInfo));

  // ---------- 12-3. DB 구조 변경: 예전 DB(검색용 본문 칸 없음)도 자동으로 따라옴 ----------
  // 업데이트 직전 1시간 안의 방문자 댓글(bf-new)은 작성 기록으로 옮겨 도배 제한이 이어지게, 오래된 것(bf-old)·관리자 댓글(bf-adm)은 옮기지 않음
  {
    const kst = (m) => new Date(Date.now() + 9 * 3600e3 - m * 60e3).toISOString().slice(0, 19).replace('T', ' ');
    d1(`INSERT INTO comments (post_id, name, content, is_admin, ip_hash, ip48, created_at) VALUES (${gameId}, '백필', 'x', 0, 'bf-new', 'bf48', '${kst(5)}'), (${gameId}, '백필', 'x', 0, 'bf-old', 'bf48', '${kst(120)}'), (${gameId}, '백필', 'x', 1, 'bf-adm', 'bf48', '${kst(5)}')`);
  }
  d1("ALTER TABLE posts DROP COLUMN body_text; ALTER TABLE posts DROP COLUMN no_copy; DROP TABLE comment_log; DELETE FROM settings WHERE k = 'schema_version'");
  // (틀린 기록 표도 1.4.0 모양으로: ip_hash·created_at 두 칸만)
  d1('DROP TABLE comment_fails; CREATE TABLE comment_fails (ip_hash TEXT NOT NULL, created_at TEXT NOT NULL); CREATE INDEX idx_comment_fails ON comment_fails (ip_hash, created_at)');
  const cols0 = d1("SELECT COUNT(*) AS n FROM pragma_table_info('posts') WHERE name = 'body_text'");
  r = await V.goto(B + '/list');
  const cols1 = d1("SELECT COUNT(*) AS n FROM pragma_table_info('posts') WHERE name = 'body_text'");
  const ver = d1("SELECT v FROM settings WHERE k = 'schema_version'");
  const nc1 = d1("SELECT COUNT(*) AS n FROM pragma_table_info('posts') WHERE name = 'no_copy'");
  const st1 = d1("SELECT COUNT(*) AS n FROM pragma_table_info('posts') WHERE name = 'submit_tok'");
  const cl1 = d1("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'comment_log'");
  const cf1 = d1("SELECT (SELECT COUNT(*) FROM pragma_table_info('comment_fails') WHERE name IN ('ip48', 'cid')) + (SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN ('idx_comment_fails_ip48', 'idx_comment_fails_cid', 'idx_comment_fails_at')) AS n");
  check('DB 구조 변경: 빠진 칸·표 자동 추가·번호 기록', /"n": 0/.test(cols0) && /"n": 1/.test(cols1) && /"n": 1/.test(nc1) && /"n": 1/.test(st1) && /"n": 1/.test(cl1) && /"n": 5/.test(cf1) && /"v": "6"/.test(ver) && r.status() === 200, ver + ' ' + cf1);
  const bf = JSON.parse(d1("SELECT group_concat(ip_hash) AS k FROM comment_log WHERE ip_hash LIKE 'bf-%'"))[0].results[0].k;
  check('DB 구조 변경(v5): 최근 1시간 방문자 댓글만 작성 기록으로 옮김 (오래된 것·관리자 댓글 제외)', bf === 'bf-new', String(bf));
  d1("DELETE FROM comments WHERE name = '백필'; DELETE FROM comment_log WHERE ip_hash LIKE 'bf-%'");
  check('DB 구조 변경 뒤 검색 정상', await search(V, '등불') === 1);

  // ---------- 13. 비밀번호 변경·다른 기기 로그아웃 ----------
  const other = await (await b.newContext()).newPage();
  await other.goto(B + '/login'); await other.fill('input[name=password]', PW); await Promise.all([other.waitForNavigation(), other.click('button[type=submit]')]);
  check('두 번째 기기 로그인', await other.locator('a[aria-label="설정"]').count() === 1);
  await A.goto(B + '/settings#manage'); await A.click('#sub-security');
  await A.fill('#password input[name=current]', 'not-current'); await A.fill('#password input[name=password]', PW2); await A.fill('#password input[name=password2]', PW2);
  await Promise.all([A.waitForNavigation(), A.click('#password button[type=submit]')]);
  check('비밀번호 변경: 현재 비밀번호 틀림', (await A.content()).includes('현재 비밀번호가 올바르지 않습니다'));
  await A.click('#sub-security').catch(() => {});
  const trustBefore = ((await A.context().cookies()).find((x) => x.name === 'site_t') || {}).value;
  await A.fill('#password input[name=current]', PW); await A.fill('#password input[name=password]', PW2); await A.fill('#password input[name=password2]', PW2);
  await Promise.all([A.waitForNavigation(), A.click('#password button[type=submit]')]);
  const trustAfter = ((await A.context().cookies()).find((x) => x.name === 'site_t') || {}).value;
  check('비밀번호를 바꾼 이 기기에는 믿는 기기 표시를 새 비밀값으로 다시 줌', !!trustAfter && trustAfter !== trustBefore);
  check('비밀번호 변경 성공 (이 기기 유지)', (await A.content()).includes('비밀번호를 변경했습니다') && await A.locator('a[aria-label="설정"]').count() === 1);
  await other.goto(B + '/list');
  check('다른 기기 로그인 끊김', await other.locator('a[aria-label="설정"]').count() === 0);
  await other.goto(B + '/login'); await other.fill('input[name=password]', PW2); await Promise.all([other.waitForNavigation(), other.click('button[type=submit]')]);
  check('새 비밀번호로 로그인', await other.locator('a[aria-label="설정"]').count() === 1);
  // 로그아웃
  // 톱니바퀴: 첫 번째 누름 → 문 아이콘만 펼쳐짐(이동 없음), 바깥 누름 → 접힘, 펼친 채 한 번 더 → 관리자 페이지
  await A.goto(B + '/list');
  check('설정 화면 보안 탭에는 이 브라우저 로그아웃 버튼 없음 (스크립트가 켜져 있으면)', await (async () => { const P = await A.context().newPage(); await P.goto(B + '/settings'); const n = await P.locator('#subpanel-security form[action="/logout"]').count(); await P.close(); return n === 0; })());
  await A.goto(B + '/logout'); // 주소만 열어서는(GET) 로그아웃되지 않음
  check('로그아웃 주소를 그냥 열면 로그아웃 안 됨', await A.locator('a[aria-label="설정"]').count() === 1);
  await A.goto(B + '/list');
  check('톱니바퀴 처음엔 문 아이콘 숨김', await A.locator('#admin-drop').isHidden());
  await A.click('#admin-gear');
  check('톱니바퀴 1번 누름 → 문 아이콘 펼침 (이동 없음)', A.url() === B + '/list' && await A.locator('#admin-drop button').isVisible() && await A.getAttribute('#admin-gear', 'aria-expanded') === 'true');
  await A.click('main');
  check('바깥 누름 → 접힘', await A.locator('#admin-drop').isHidden());
  await A.click('#admin-gear'); await Promise.all([A.waitForNavigation(), A.click('#admin-gear')]);
  check('펼친 채 톱니바퀴 한 번 더 → 관리자 페이지', A.url().startsWith(B + '/settings'));
  await A.click('#admin-gear'); await A.keyboard.press('Escape');
  check('Esc → 접힘', await A.locator('#admin-drop').isHidden());
  await A.click('#admin-gear');
  await Promise.all([A.waitForNavigation(), A.click('#admin-drop button')]);
  check('이 브라우저 로그아웃 → 첫 페이지', A.url() === B + '/' && await A.locator('a[aria-label="관리자 로그인"]').count() === 1);
  check('다른 기기는 로그인 유지', (await other.goto(B + '/list'), await other.locator('a[aria-label="설정"]').count() === 1));
  // 스크립트를 끈 브라우저: 문 아이콘을 펼칠 수 없으므로 설정 → 보안에 로그아웃 버튼이 나옴
  {
    const nc = await b.newContext({ javaScriptEnabled: false, userAgent: UA }); const N = await nc.newPage();
    await N.goto(B + '/login'); await N.fill('input[name=password]', PW2); await Promise.all([N.waitForNavigation(), N.click('button[type=submit]')]);
    await N.goto(B + '/settings');
    const btn = N.locator('#subpanel-security form[action="/logout"] button');
    check('스크립트 꺼짐: 설정 → 보안에 이 브라우저 로그아웃 버튼', await btn.count() === 1);
    await Promise.all([N.waitForNavigation(), btn.click()]);
    check('스크립트 꺼짐: 로그아웃 → 첫 페이지', new URL(N.url()).pathname === '/' && !new URL(N.url()).search && await N.locator('a[aria-label="관리자 로그인"]').count() === 1);
    await nc.close();
  }

  // ---------- 14. 사진 정리 화면 ----------
  await other.goto(B + '/settings/images');
  check('사진 정리 화면 열림', (await other.content()).includes('사진 정리'));
  // 실제 서버: 선택 삭제는 새 주소, 옛 주소로 온 요청(예전 화면)은 지우지 않고 안내
  {
    await other.goto(B + '/settings');
    const csrf = await other.$eval('input[name=csrf]', (e) => e.value);
    const r1 = await other.request.post(B + '/settings/images/delete', { form: { csrf }, maxRedirects: 0 });
    check('사진 정리: 새 주소로 지우기 요청을 받음', r1.status() === 303 && r1.headers().location === '/settings/images?deleted=0&picked=0&bytes=0', r1.status() + ' ' + r1.headers().location);
    const r2 = await other.request.post(B + '/settings/images', { form: { csrf }, maxRedirects: 0 });
    check('사진 정리: 옛 주소로 온 요청은 지우지 않고 안내', r2.status() === 303 && r2.headers().location === '/settings/images?stale=1', r2.status() + ' ' + r2.headers().location);
    await other.goto(B + '/settings/images?stale=1');
    check('사진 정리: 옛 화면 안내 문구', (await other.content()).includes('「사진 정리」 페이지가 바뀌어 아무것도 지우지 않았습니다. 재시도해 주세요.'));
  }

  // 사진 정리 화면 스크립트 (서버에 3일 지난 사진을 만들 수 없어 같은 꼴의 가짜 화면으로)
  {
    const n = ['2026/01/01000000_aaaaabbbbb', '2026/01/02000000_aaaaabbbbb', '2026/01/03000000_aaaaabbbbb', '2026/01/04000000_aaaaabbbbb'];
    const page = `<!doctype html><meta charset="utf-8"><p data-draft-hint hidden>안내</p><form data-img-clean method="post" action="/__img-clean-done">
      <button type="button" data-pick-all hidden>모두 고르기</button>
      ${n.map((v) => `<label><input type="checkbox" name="pick" value="${v}"></label>`).join('')}
      <button type="submit" data-pick-submit>고른 사진 지우기</button></form><script src="/assets/site.js"></script>`;
    const ic = await b.newContext({ userAgent: UA }); const P = await ic.newPage(); watch(P, 'img-clean');
    await P.route(B + '/__img-clean', (r) => r.fulfill({ contentType: 'text/html', body: page }));
    await P.addInitScript((v) => {
      if (sessionStorage.getItem('seeded')) return; sessionStorage.setItem('seeded', '1');
      localStorage.setItem('site-draft-new-time', String(Date.now()));
      localStorage.setItem('site-draft-new-draft', `<img src="/uploads/${v[0]}_m.webp"> <a href="/uploads/${v[1]}.webp-copy">x</a>`);
    }, n);
    await P.goto(B + '/__img-clean');
    const draft = async (i) => P.$eval(`input[value="${n[i]}"]`, (e) => e.dataset.draft || '');
    check('사진 정리: 임시 저장본의 사진에 표시', (await draft(0)) === '1' && (await P.isVisible('[data-draft-hint]')));
    check('사진 정리: 주소 끝이 다른 것(.webp-copy)엔 표시 안 함', (await draft(1)) === '');
    check('사진 정리: 0장이면 지우기 버튼 꺼짐', await P.$eval('[data-pick-submit]', (e) => e.disabled && e.textContent === '고른 사진 지우기 (0장)'));
    // 화면을 연 뒤 다른 탭에서 임시 저장 → 모두 고르기 때 다시 읽어 뺌
    await P.evaluate((v) => { localStorage.setItem('site-draft-9-time', String(Date.now())); localStorage.setItem('site-draft-9-draft', `<img src="/uploads/${v}.jpg">`); }, n[2]);
    await P.click('[data-pick-all]');
    const picked = await P.$$eval('input[name=pick]', (xs) => xs.map((x) => x.checked));
    check('사진 정리: 모두 고르기는 임시 저장 사진을 뺌 (화면을 연 뒤 저장한 것도)', JSON.stringify(picked) === '[false,true,false,true]', JSON.stringify(picked));
    check('사진 정리: 버튼·확인 창 장수', await P.$eval('[data-pick-submit]', (e) => !e.disabled && e.textContent === '고른 사진 지우기 (2장)' && e.dataset.confirm === '선택한 사진 2장을 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.'));
    const save = (k, v) => P.evaluate(([k, v]) => { localStorage.setItem(`site-draft-${k}-time`, String(Date.now())); localStorage.setItem(`site-draft-${k}-draft`, `<img src="/uploads/${v}_t.webp">`); }, [k, v]);
    const checked = () => P.$$eval('input[name=pick]', (xs) => JSON.stringify(xs.map((x) => x.checked)));
    // 고를 수 있는 칸이 모두 체크된 채 다시 누르면 모두 풂 (직접 체크한 임시 저장 칸도)
    await P.check(`input[value="${n[0]}"]`);
    await P.click('[data-pick-all]');
    check('사진 정리: 모두 체크된 채 다시 누른 모두 고르기는 모두 풂', (await checked()) === '[false,false,false,false]'
      && await P.$eval('[data-pick-submit]', (e) => e.disabled && e.textContent === '고른 사진 지우기 (0장)'), await checked());
    await P.click('[data-pick-all]');
    check('사진 정리: 하나도 없을 때 누르면 모두 고름', (await checked()) === '[false,true,false,true]', await checked());
    await P.uncheck(`input[value="${n[1]}"]`);
    await P.click('[data-pick-all]');
    check('사진 정리: 일부만 체크됐을 때 누르면 모두 고름', (await checked()) === '[false,true,false,true]'
      && await P.$eval('[data-pick-submit]', (e) => e.textContent === '고른 사진 지우기 (2장)'), await checked());
    // 안 고른 칸이 다른 탭에서 임시 저장 → 다시 읽은 뒤엔 남은 칸이 모두 체크돼 있으니 모두 풂
    await P.uncheck(`input[value="${n[1]}"]`);
    await save(10, n[1]);
    await P.click('[data-pick-all]');
    check('사진 정리: 모두 고르기는 임시 저장을 다시 읽은 뒤 모두 체크됐는지 판단', (await checked()) === '[false,false,false,false]' && (await draft(1)) === '1', await checked());
    await P.click('[data-pick-all]');
    check('사진 정리: 새로 임시 저장된 칸은 빼고 고름', (await checked()) === '[false,false,false,true]'
      && await P.$eval('[data-pick-submit]', (e) => e.textContent === '고른 사진 지우기 (1장)'), await checked());
    // 고른 뒤 다른 탭에서 임시 저장 → 바로 지우기: 멈추고 체크를 풀고 알림
    for (const v of n.slice(0, 3)) await P.uncheck(`input[value="${v}"]`);
    await P.check(`input[value="${n[3]}"]`);
    await save(11, n[3]);
    const said = [];
    const onDialog = (d) => { said.push(d.message()); d.dismiss(); };
    P.on('dialog', onDialog);
    await P.click('[data-pick-submit]');
    await P.waitForTimeout(300);
    P.off('dialog', onDialog);
    check('사진 정리: 지우기 순간 새로 임시 저장된 사진이 있으면 멈추고 빼고 알림',
      JSON.stringify(said) === JSON.stringify(['선택한 사진 중 1장이 임시 저장글에 신규 추가되어 선택에서 제외했습니다. 「임시 저장」 표시를 확인한 뒤 다시 눌러 주세요.'])
      && (await checked()) === '[false,false,false,false]' && (await draft(3)) === '1'
      && await P.$eval('[data-pick-submit]', (e) => e.disabled && e.textContent === '고른 사진 지우기 (0장)'), JSON.stringify(said));
    // 확인 창이 떠 있는 동안 다른 탭이 임시 저장 → 확인을 눌러도 보내지 않고 체크를 풀고 알림
    const sent = [];
    await P.route(B + '/__img-clean-done', (r) => { sent.push(r.request().postData()); r.fulfill({ contentType: 'text/html', body: 'done' }); });
    await P.evaluate(() => ['10', '11'].forEach((k) => { localStorage.removeItem(`site-draft-${k}-time`); localStorage.removeItem(`site-draft-${k}-draft`); }));
    await P.reload();
    const P2 = await ic.newPage();
    await P2.route(B + '/__blank', (r) => r.fulfill({ contentType: 'text/html', body: '' }));
    await P2.goto(B + '/__blank');
    await P.click('[data-pick-all]');
    check('사진 정리: (반례 준비) 남은 2장 고름', (await checked()) === '[false,true,false,true]', await checked());
    const said2 = [];
    const onDialog2 = async (d) => {
      said2.push(d.type() + ':' + d.message());
      if (d.type() === 'confirm') {
        await P2.evaluate((v) => { localStorage.setItem('site-draft-12-time', String(Date.now())); localStorage.setItem('site-draft-12-draft', `<img src="/uploads/${v}.png">`); }, n[1]);
        await d.accept();
      } else await d.dismiss();
    };
    P.on('dialog', onDialog2);
    await P.click('[data-pick-submit]');
    await P.waitForTimeout(500);
    P.off('dialog', onDialog2);
    check('사진 정리: 확인 창이 열린 사이 임시 저장되면 확인 뒤에도 보내지 않고 빼고 알림',
      JSON.stringify(said2) === JSON.stringify(['confirm:선택한 사진 2장을 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.', 'alert:선택한 사진 중 1장이 임시 저장글에 신규 추가되어 선택에서 제외했습니다. 「임시 저장」 표시를 확인한 뒤 다시 눌러 주세요.'])
      && !sent.length && (await checked()) === '[false,false,false,true]'
      && await P.$eval('[data-pick-submit]', (e) => e.textContent === '고른 사진 지우기 (1장)'), JSON.stringify(said2) + ' sent=' + sent.length);
    // 확인 창에서 취소 → 보내지 않음
    P.once('dialog', (d) => d.dismiss());
    await P.click('[data-pick-submit]');
    await P.waitForTimeout(300);
    check('사진 정리: 확인 창에서 취소하면 보내지 않음', !sent.length && (await checked()) === '[false,false,false,true]');
    // 확인 뒤 기다리는 사이 체크를 풀고 다른 탭이 그 사진을 임시 저장 → 확인한 선택으로 되돌린 뒤 다시 읽어 걸러냄
    const said3 = [];
    const onDialog3 = async (d) => {
      said3.push(d.type());
      if (d.type() !== 'confirm') return d.dismiss();
      await d.accept();
      await P.$eval(`input[value="${n[3]}"]`, (e) => { e.checked = false; });
      await P2.evaluate((v) => { localStorage.setItem('site-draft-13-time', String(Date.now())); localStorage.setItem('site-draft-13-draft', `<img src="/uploads/${v}.jpg">`); }, n[3]);
    };
    P.on('dialog', onDialog3);
    await P.click('[data-pick-submit]');
    await P.waitForTimeout(600);
    P.off('dialog', onDialog3);
    check('사진 정리: 확인 뒤 체크를 풀어도 그 사이 임시 저장된 사진은 걸러내고 알림',
      JSON.stringify(said3) === '["confirm","alert"]' && !sent.length && (await checked()) === '[false,false,false,false]'
      && await P.$eval('[data-pick-submit]', (e) => e.disabled && e.textContent === '고른 사진 지우기 (0장)'), JSON.stringify(said3) + ' sent=' + sent.length);
    await P.evaluate(() => { localStorage.removeItem('site-draft-13-time'); localStorage.removeItem('site-draft-13-draft'); });
    await P.reload();
    await P.check(`input[value="${n[3]}"]`);
    // 확인 뒤 기다리는 사이 확인한 사진이 임시 저장되고 「모두 고르기」를 눌러도: 되돌린 뒤 걸러내고 알림, 보내지 않음
    // (다른 탭의 저장은 도착 시점이 들쭉날쭉해 같은 화면에서 저장해 순서를 고정)
    const said5 = [];
    const onDialog5 = async (d) => {
      said5.push(d.type());
      if (d.type() !== 'confirm') return d.dismiss();
      await d.accept();
      await P.evaluate((v) => {
        localStorage.setItem('site-draft-14-time', String(Date.now()));
        localStorage.setItem('site-draft-14-draft', `<img src="/uploads/${v}.jpg">`);
        document.querySelector('[data-pick-all]').click();
      }, n[3]);
    };
    P.on('dialog', onDialog5);
    await P.click('[data-pick-submit]');
    await P.waitForTimeout(600);
    P.off('dialog', onDialog5);
    const tagged = await P.$eval(`input[value="${n[3]}"]`, (e) => !e.checked && e.dataset.draft === '1' && !!e.parentNode.querySelector('.draft-tag')).catch(() => null);
    check('사진 정리: 확인 뒤 기다리는 사이 임시 저장되고 모두 고르기를 눌러도 그 사진은 보내지 않고 알림',
      JSON.stringify(said5) === '["confirm","alert"]' && !sent.length && tagged, `${JSON.stringify(said5)} sent=${sent.join('|')} tagged=${tagged}`);
    sent.length = 0;
    await P.evaluate(() => { localStorage.removeItem('site-draft-14-time'); localStorage.removeItem('site-draft-14-draft'); });
    await P.goto(B + '/__img-clean');
    await P.check(`input[value="${n[3]}"]`);
    // 확인 뒤 기다리는 사이 체크·「모두 고르기」를 실제로 누르고 다시 눌러도: 버튼은 잠긴 채, 확인한 선택만, 확인 창·요청 1번
    const said4 = [];
    let during = null;
    const onDialog4 = async (d) => {
      said4.push(d.type());
      if (d.type() !== 'confirm' || said4.length > 1) return d.type() === 'confirm' ? d.accept() : d.dismiss();
      await d.accept();
      during = await P.evaluate((v) => {
        const btn = document.querySelector('[data-pick-submit]');
        const box = (i) => document.querySelector(`input[value="${v[i]}"]`);
        box(0).click(); box(3).click();
        const a = btn.disabled;
        document.querySelector('[data-pick-all]').click();
        const b = btn.disabled;
        btn.click();
        return [a, b, btn.disabled];
      }, n);
    };
    P.on('dialog', onDialog4);
    await Promise.all([P.waitForURL(B + '/__img-clean-done').catch(() => {}), P.click('[data-pick-submit]')]);
    await P.waitForTimeout(400);
    P.off('dialog', onDialog4);
    check('사진 정리: 확인 뒤 기다리는 사이 체크·모두 고르기를 눌러도 버튼은 잠긴 채, 확인한 사진만 1번 보냄',
      JSON.stringify(during) === '[true,true,true]' && JSON.stringify(said4) === '["confirm"]' && sent.length === 1 && new URLSearchParams(sent[0]).getAll('pick').join() === n[3],
      `${JSON.stringify(during)} ${JSON.stringify(said4)} ${sent.join('|')}`);
    await ic.close();
    // 저장소를 못 읽는 브라우저: 모두 고르기·안내를 숨김
    const bc = await b.newContext({ userAgent: UA }); const Q = await bc.newPage();
    await Q.route(B + '/__img-clean', (r) => r.fulfill({ contentType: 'text/html', body: page }));
    await Q.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }); });
    await Q.goto(B + '/__img-clean');
    check('사진 정리: 저장소를 못 읽으면 모두 고르기·안내 숨김', !(await Q.isVisible('[data-pick-all]')) && !(await Q.isVisible('[data-draft-hint]')));
    await bc.close();
    // 모든 칸이 임시 저장: 직접 체크한 칸이 있어도 모두 고르기를 누르면 모두 풂
    const ac = await b.newContext({ userAgent: UA }); const A = await ac.newPage(); watch(A, 'img-clean-all-draft');
    await A.route(B + '/__img-clean', (r) => r.fulfill({ contentType: 'text/html', body: page }));
    await A.addInitScript((v) => {
      localStorage.setItem('site-draft-all-time', String(Date.now()));
      localStorage.setItem('site-draft-all-draft', v.map((x) => `<img src="/uploads/${x}.jpg">`).join(''));
    }, n);
    await A.goto(B + '/__img-clean');
    await A.check(`input[value="${n[0]}"]`); await A.check(`input[value="${n[2]}"]`);
    const before = await A.$$eval('input[name=pick]', (xs) => xs.map((x) => x.checked + ':' + (x.dataset.draft || '')).join());
    await A.click('[data-pick-all]');
    const after = await A.$$eval('input[name=pick]', (xs) => JSON.stringify(xs.map((x) => x.checked)));
    check('사진 정리: 모든 칸이 임시 저장이면 모두 고르기는 모두 풂', before === 'true:1,false:1,true:1,false:1' && after === '[false,false,false,false]'
      && await A.$eval('[data-pick-submit]', (e) => e.disabled && e.textContent === '고른 사진 지우기 (0장)'), before + ' ' + after);
    await ac.close();
  }

  // ---------- 15. 휴대폰 화면 가로 넘침 (320px·390px) ----------
  for (const d of ['iPhone SE', 'iPhone 13']) {
    const mctx = await b.newContext({ ...devices[d] }); const mp = await mctx.newPage(); watch(mp, d);
    await mp.goto(B + '/login'); await mp.fill('input[name=password]', PW2); await Promise.all([mp.waitForNavigation(), mp.click('button[type=submit]')]);
    const over = [];
    for (const u of ['/', '/list', '/list?q=' + encodeURIComponent('등불'), '/post?id=' + gameId, '/about', '/settings', '/write', '/about/edit', '/settings/images']) {
      await mp.goto(B + u, { waitUntil: 'networkidle' });
      const o = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (o > 0) over.push(`${u} +${o}px`);
    }
    check(`${d}: 화면 가로 넘침 없음`, over.length === 0, over.join(', '));
    await mctx.close();
  }

  // (앞에서 로그아웃했으므로 바뀐 비밀번호로 다시 로그인)
  await A.goto(B + '/login');
  await A.fill('input[name=password]', PW2); await Promise.all([A.waitForNavigation(), A.click('button[type=submit]')]);
  // ---------- 16. 콘텐츠 보안 정책: 본문에 넣은 스크립트는 실행되지 않고, 사이트 스크립트·확인창은 그대로 ----------
  const errsBefore = pageErrors.length;
  const evilId = await write(DIARY, { title: 'CSP 시험' }, '<p>본문</p><script>window.__csp1 = 1</script><p><img src="/nope.png" onerror="window.__csp2 = 1"></p>');
  const P2 = await visCtx.newPage();
  const rr = await P2.goto(B + '/post?id=' + evilId);
  const cspHeader = rr.headers()['content-security-policy'] || '';
  check('화면 응답에 script-src (nonce)', /script-src 'self' 'nonce-[0-9a-f]{32}'/.test(cspHeader), cspHeader);
  await P2.waitForTimeout(500);
  check('본문의 <script>·onerror 는 실행되지 않음', !(await P2.evaluate(() => window.__csp1 || window.__csp2)));
  check('사이트 스크립트는 동작 (맨 위로 버튼)', (await P2.locator('.to-top').count()) === 1);
  const nonces = await P2.$$eval('script:not([src])', (ss) => ss.map((x) => x.nonce || x.getAttribute('nonce') || ''));
  check('사이트가 넣은 인라인 스크립트에는 nonce, 본문 스크립트에는 없음', nonces.filter(Boolean).length === 1 && nonces.length === 2, JSON.stringify(nonces));
  await P2.close();
  // 이 시험 글에서 일부러 막힌 스크립트 경고는 오류로 세지 않음
  // (글쓰기 편집기 안에서도 막히므로 편집 화면의 경고도 포함)
  for (let i = pageErrors.length - 1; i >= errsBefore; i--) if (pageErrors[i].includes('id=' + evilId) || /Content Security Policy/.test(pageErrors[i])) pageErrors.splice(i, 1);

  // ---------- 17. 글 작성 날짜: 없는 날짜(13월)는 지금 시각으로 ----------
  await A.goto(B + '/write?cat=' + DIARY);
  const badDate = await A.evaluate(async (cat) => {
    const fd = new FormData();
    fd.append('csrf', document.querySelector('input[name=csrf]').value);
    fd.append('category', cat); fd.append('title', '날짜 시험'); fd.append('content', '<p>x</p>');
    fd.append('created_at', '2026-13-45T10:00');
    const r = await fetch('/write', { method: 'POST', body: fd });
    return r.url;
  }, DIARY);
  const dateRow = d1("SELECT created_at FROM posts WHERE title = '날짜 시험'");
  check('없는 날짜는 받지 않음', /\/post\?id=\d+/.test(badDate) && !dateRow.includes('2026-13') && /"created_at": "\d{4}-\d{2}-\d{2} /.test(dateRow), dateRow.replace(/\s+/g, ' ').slice(0, 120));
  // 새 글: 작성일 칸에 미리 채워진 값(글쓰기 화면을 연 시각)을 그대로 두면 저장하는 지금 시각, 직접 바꾸면 그 값
  {
    const shownField = await A.locator('input[name=created_at_shown]').count();
    await A.evaluate(async (cat) => {
      for (const [title, dt] of [['날짜 그대로', '2020-01-01T09:00'], ['날짜 바꿈', '2020-01-02T09:00']]) {
        const fd = new FormData();
        fd.append('csrf', document.querySelector('input[name=csrf]').value);
        fd.append('category', cat); fd.append('title', title); fd.append('content', '<p>x</p>');
        fd.append('created_at', dt); fd.append('created_at_shown', '2020-01-01T09:00');
        await fetch('/write', { method: 'POST', body: fd });
      }
    }, DIARY);
    const kept = d1("SELECT created_at FROM posts WHERE title = '날짜 그대로'"), changed = d1("SELECT created_at FROM posts WHERE title = '날짜 바꿈'");
    check('새 글 작성일: 손대지 않았으면 저장한 시각, 바꿨으면 그 값', shownField === 1 && !kept.includes('2020-') && /"created_at": "\d{4}-/.test(kept) && changed.includes('2020-01-02 09:00:00'),
      (kept + changed).replace(/\s+/g, ' ').slice(0, 200));
  }

  // ---------- 18. 휴대폰용 중간 크기 사진(srcset) ----------
  const midUp = await A.evaluate(async ([b64, token]) => {
    const bin = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const fd = new FormData();
    fd.append('file', new Blob([bin], { type: 'image/jpeg' }), 'x.jpg');
    fd.append('mid', new Blob([bin], { type: 'image/jpeg' }), 'mid.jpg');
    fd.append('mid_width', '1280'); fd.append('width', '2000'); fd.append('height', '1000');
    const res = await fetch('/upload', { method: 'POST', headers: { 'X-CSRF-Token': token }, body: fd });
    return res.json();
  }, [fs.readFileSync(FX('clean.jpg')).toString('base64'), await csrf()]);
  check('업로드: 중간 크기 사진도 저장', /_m\.jpg$/.test(midUp.mid || '') && midUp.midWidth === 1280, JSON.stringify(midUp));
  const midGet = await A.request.get(B + midUp.mid);
  check('중간 크기 사진 열림', midGet.status() === 200);
  // 끌어다 놓기·붙여넣기처럼 편집기가 직접 올린 큰 사진에도 srcset 이 붙음
  await A.goto(B + '/write?cat=' + DIARY);
  await A.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
  const pasted = await A.evaluate(async () => {
    const ed = tinymce.get('editor-area');
    const cv = document.createElement('canvas'); cv.width = 2000; cv.height = 1000;
    const x = cv.getContext('2d'); for (let i = 0; i < 40; i++) { x.fillStyle = `hsl(${i * 9},70%,50%)`; x.fillRect(i * 50, 0, 50, 1000); }
    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
    const info = ed.editorUpload.blobCache.create('paste' + Date.now(), blob, btoa('x'));
    ed.editorUpload.blobCache.add(info);
    ed.setContent('<p><img src="' + info.blobUri() + '"></p>');
    await ed.uploadImages();
    await new Promise((r) => setTimeout(r, 800));
    const img = ed.getBody().querySelector('img');
    return { src: img.getAttribute('src'), srcset: img.getAttribute('srcset') || '', width: img.getAttribute('width') };
  });
  check('끌어다 놓기·붙여넣기 사진에도 srcset·크기', /^\/uploads\//.test(pasted.src) && /_m\.(webp|jpg) 1280w/.test(pasted.srcset) && pasted.srcset.includes(pasted.src + ' 2000w') && pasted.width === '2000', JSON.stringify(pasted));
  await A.evaluate(() => tinymce.get('editor-area').setDirty(false));

  // 조회수: 헤더만 묻는 HEAD 요청은 세지 않음
  const viewsOf = (id) => (d1(`SELECT views FROM posts WHERE id = ${id}`).match(/"views": (\d+)/) || [])[1];
  const vBefore = viewsOf(evilId);
  const headCtx = await b.newContext({ userAgent: UA });
  for (let i = 0; i < 3; i++) await headCtx.request.head(B + '/post?id=' + evilId);
  const vAfterHead = viewsOf(evilId);
  await headCtx.request.get(B + '/post?id=' + evilId);
  await headCtx.close();
  check('조회수: HEAD 요청은 안 셈 (GET 은 셈)', vBefore === vAfterHead && Number(viewsOf(evilId)) === Number(vBefore) + 1, `${vBefore} → HEAD ${vAfterHead} → GET ${viewsOf(evilId)}`);

  // ---------- 18-9. 새 글 임시 저장 칸은 탭마다 따로 (두 탭이 서로의 임시 저장본을 덮어쓰지 않게) ----------
  {
    await A.goto(B + '/list');
    const ctx = A.context();
    const open = async () => { const p = await ctx.newPage(); await p.goto(B + '/write'); await p.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized); return p; };
    const p1 = await open();
    const p2 = await open();
    const k1 = await p1.evaluate(() => document.getElementById('write-form').dataset.draftKey);
    const k2 = await p2.evaluate(() => document.getElementById('write-form').dataset.draftKey);
    await p2.close();
    await p1.close();
    await A.evaluate(() => { for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (/^site-draft-new/.test(k)) localStorage.removeItem(k); } });
    check('새 글 임시 저장 칸: 동시에 연 새 글 탭 두 개는 서로 다른 칸을 씀', k1 === 'site-draft-new' && /^site-draft-new-[a-z0-9]+$/.test(k2), `${k1} | ${k2}`);
    const keyOf = (p) => p.evaluate(() => document.getElementById('write-form').dataset.draftKey);
    // 탭 복제(탭 정보가 그대로 복사됨)도 다른 화면으로 봄
    const q1 = await open();
    const ss = await q1.evaluate(() => ({ key: sessionStorage.getItem('draft-new-key'), tok: sessionStorage.getItem('draft-new-tok') }));
    const dup = await ctx.newPage();
    await dup.addInitScript((v) => { if (!sessionStorage.getItem('dup-done')) { sessionStorage.setItem('dup-done', '1'); sessionStorage.setItem('draft-new-key', v.key); sessionStorage.setItem('draft-new-tok', v.tok); } }, ss);
    await dup.goto(B + '/write'); await dup.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
    const kq = await keyOf(q1), kd = await keyOf(dup);
    // 복제한 탭은 원래 탭의 화면번호를 앞 화면 것으로 물려받음: 원래 탭이 그 뒤 이 칸을 다시 쓰는 중이면, 깨어난 복제 탭은 같이 쓰지 않고 옮김
    const dupMoved = await dup.evaluate((tok) => {
      const f = document.getElementById('write-form');
      const k0 = f.dataset.draftKey;
      localStorage.setItem(k0 + '-alive', tok + ':' + Date.now() + ':');
      document.dispatchEvent(new Event('visibilitychange'));
      return [k0, f.dataset.draftKey, localStorage.getItem(k0 + '-alive').split(':')[0] === tok];
    }, ss.tok);
    await dup.close();
    check('새 글 임시 저장 칸: 복제한 탭이 깨어났을 때 원래 탭이 쓰는 중인 칸이면 같이 쓰지 않고 옮김', dupMoved[1] !== dupMoved[0] && dupMoved[2], JSON.stringify(dupMoved));
    check('새 글 임시 저장 칸: 복제한 탭도 원래 탭과 다른 칸을 씀', kq !== kd, `${kq} | ${kd}`);
    // 저장을 누르면 그 칸을 예약: 같은 탭에서 다시 열린 화면(저장 실패·로그인 후)은 그 칸을 잇고, 그사이 연 다른 탭은 쓰지 않음
    await q1.evaluate(() => { const f = document.getElementById('write-form'); f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    const rec = await q1.evaluate((k) => localStorage.getItem(k + '-alive'), kq);
    await q1.reload(); await q1.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
    const kAgain = await keyOf(q1);
    const q2 = await open();
    const kOther = await keyOf(q2);
    await q2.close();
    await q1.close();
    await A.evaluate(() => { for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (/^site-draft-new/.test(k)) localStorage.removeItem(k); } sessionStorage.removeItem('draft-pending'); });
    check('새 글 임시 저장 칸: 저장을 누른 칸은 같은 탭이 다시 이어 쓰고, 그사이 연 다른 탭은 쓰지 않음', /:1$/.test(String(rec)) && kAgain === kq && kOther !== kq, `${rec} | ${kq} → ${kAgain} | ${kOther}`);
    // 휴대폰이 얼려 둔 탭이 깨어났는데 그사이 다른 탭이 이 칸을 쓰는 중: 남의 칸을 덮어쓰지 않고 새 칸으로 옮김 (쓰던 내용도 같이)
    const z = await open();
    const moved = await z.evaluate(async () => {
      const f = document.getElementById('write-form');
      const ed = tinymce.get('editor-area');
      const k0 = f.dataset.draftKey;
      ed.setContent('<p>얼었던 탭의 글</p>'); ed.setDirty(true);
      const other = 'othertab:' + Date.now() + ':';
      localStorage.setItem(k0 + '-draft', '<p>다른 탭의 글</p>');
      localStorage.setItem(k0 + '-alive', other);
      document.dispatchEvent(new Event('visibilitychange'));
      const k1 = f.dataset.draftKey;
      ed.plugins.autosave.storeDraft();
      return {
        k0, k1, keptAlive: localStorage.getItem(k0 + '-alive') === other,
        keptDraft: localStorage.getItem(k0 + '-draft') === '<p>다른 탭의 글</p>',
        newDraft: String(localStorage.getItem(k1 + '-draft')).includes('얼었던 탭의 글'),
        newAlive: String(localStorage.getItem(k1 + '-alive')).split(':')[0] !== 'othertab',
        session: sessionStorage.getItem('draft-new-key') === k1,
      };
    });
    await z.close();
    await A.evaluate(() => { for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (/^site-draft-new/.test(k)) localStorage.removeItem(k); } });
    check('새 글 임시 저장 칸: 깨어난 탭은 다른 탭이 쓰는 중인 칸을 덮어쓰지 않고 새 칸으로 옮김 (쓰던 내용도 같이)',
      moved.k1 !== moved.k0 && moved.keptAlive && moved.keptDraft && moved.newDraft && moved.newAlive && moved.session, JSON.stringify(moved));
  }

  // ---------- 19. 서버 오류 알림: 팝업 → 기록 화면 → 모두 확인 ----------
  d1(`INSERT INTO settings (k, v) VALUES ('error_log', '[{"at":${Date.now()},"path":"/post","msg":"시험용 오류"}]'), ('error_unseen', '1') ON CONFLICT(k) DO UPDATE SET v = excluded.v`);
  await A.goto(B + '/list');
  check('관리자: 서버 오류 알림 팝업', (await A.locator('#notify-error').innerText().catch(() => '')).includes('서버 오류 1건'));
  r = await V.goto(B + '/list');
  check('방문자: 서버 오류 알림 없음', !(await V.content()).includes('notify-error'));
  await A.goto(B + '/settings/errors');
  check('오류 기록 화면', (await A.locator('.error-log').innerText()).includes('시험용 오류'));
  // 화면을 연 뒤 새 오류가 생김 → "모두 확인"은 화면에 보인 것만 확인 (새 오류 알림은 남음)
  d1(`UPDATE settings SET v = json_insert(v, '$[#]', json('{"at":${Date.now() + 5000},"path":"/x","msg":"화면 뒤 오류"}')) WHERE k = 'error_log'; UPDATE settings SET v = '2' WHERE k = 'error_unseen'`);
  await Promise.all([A.waitForNavigation(), A.click('button.primary')]);
  const unseenAfter = JSON.parse(d1("SELECT v FROM settings WHERE k = 'error_unseen'"))[0].results[0].v;
  check('모두 확인: 화면을 연 뒤 생긴 오류는 확인 안 한 것으로 남음', unseenAfter === '1', unseenAfter);
  await A.goto(B + '/settings/errors');
  await Promise.all([A.waitForNavigation(), A.click('button.primary')]);
  await A.goto(B + '/list');
  check('모두 확인 → 팝업 사라짐', (await A.locator('#notify-error').count()) === 0);
  r = await V.goto(B + '/settings/errors');
  check('방문자: 오류 기록 화면은 로그인으로', V.url().includes('/login'));
  // 본문이 없는 화면(설정 등)에서도 되돌릴 수 없는 버튼은 확인 창을 띄움 — 취소하면 그대로, 확인하면 실행
  await A.goto(B + '/settings/errors');
  let asked = 0;
  A.once('dialog', (d) => { asked++; d.dismiss(); });
  await A.click('button[name=clear]'); await A.waitForTimeout(500);
  check('설정 화면 확인 창: 취소하면 지우지 않음', asked === 1 && (await A.locator('.error-log').count()) === 1, `확인 창 ${asked}번`);
  A.once('dialog', (d) => { asked++; d.accept(); });
  await Promise.all([A.waitForNavigation(), A.click('button[name=clear]')]);
  check('설정 화면 확인 창: 확인하면 지움', asked === 2 && (await A.content()).includes('기록된 오류가 없습니다'));

  // ---------- 20. 로그인 시도 제한: 동시에 여러 번 보내도 5번까지만 비밀번호를 확인 ----------
  d1('DELETE FROM login_fails');
  // (다른 곳에서 온 것처럼: 앞의 시험들이 같은 곳에서 로그인을 많이 해, 빠른 PC 에서는 1분 횟수 제한(20번)에 걸릴 수 있음)
  const bruteCtx = await b.newContext({ userAgent: UA, extraHTTPHeaders: { 'CF-Connecting-IP': '198.51.100.20' } });
  const tries = await Promise.all(Array.from({ length: 12 }, (_, i) => bruteCtx.request.post(B + '/login', { form: { password: 'wrong-' + i, next: '/' } }).then((x) => x.text())));
  const checked = tries.filter((t) => /번 시 10분 동안 로그인할 수 없습니다|5번 틀렸습니다/.test(t)).length;
  const locked = tries.filter((t) => t.includes('로그인 시도가 너무 많습니다')).length;
  check('동시 로그인 시도: 5번까지만 확인, 나머지는 잠김', checked === 5 && locked === 7, `확인 ${checked} · 잠김 ${locked}`);
  check('잠긴 시도는 기록에 남지 않음 (잠금이 늘어나지 않게)', /"n": 5\b/.test(d1("SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash NOT LIKE 'lock:%'")));
  // 잠금은 5번째로 틀린 때부터 10분 (앞선 실패가 10분 넘게 지나도 잠금 표시가 남아 있는 동안은 잠김)
  d1("UPDATE login_fails SET t = t - 660 WHERE ip_hash NOT LIKE 'lock:%'");
  const stillLocked = await (await bruteCtx.request.post(B + '/login', { form: { password: 'wrong-x', next: '/' } })).text();
  check('잠금: 처음 틀린 지 10분이 지나도 5번째로 틀린 때부터 10분 동안은 잠김', stillLocked.includes('로그인 시도가 너무 많습니다'));
  d1('UPDATE login_fails SET t = t - 660');
  const unlocked = await (await bruteCtx.request.post(B + '/login', { form: { password: 'wrong-y', next: '/' } })).text();
  check('잠금: 5번째로 틀린 때부터 10분이 지나면 풀림', /로그인 실패 4번 시/.test(unlocked));
  await bruteCtx.close();
  // 사이트 전체 잠금(여러 IP 로 나눠 맞혀 보는 공격): 처음 쓰는 브라우저는 잠기지만, 전에 로그인에 성공한 브라우저(믿는 기기)는 로그인됨
  {
    d1('DELETE FROM login_fails');
    // (다른 곳에서 온 것처럼: 앞의 시험들이 같은 곳에서 로그인을 많이 해 1분 횟수 제한에 걸리지 않게)
    const tc = await b.newContext({ userAgent: UA, extraHTTPHeaders: { 'CF-Connecting-IP': '198.51.100.21' } }); const T = await tc.newPage();
    await T.goto(B + '/login'); await T.fill('input[name=password]', PW2); await Promise.all([T.waitForNavigation(), T.click('button[type=submit]')]);
    const trustCookie = (await tc.cookies()).find((x) => x.name === 'site_t');
    check('로그인하면 믿는 기기 표시가 남음 (로그인 화면에만 보내는 쿠키)', !!trustCookie && trustCookie.path === '/login' && trustCookie.httpOnly,
      `${T.url()} ${((await T.content()).match(/class="error">([^<]*)/) || [])[1] || ''} ${(await tc.cookies()).map((x) => x.name + ':' + x.path).join(',')}`);
    await tc.clearCookies(); await tc.addCookies([trustCookie]); // 로그인만 끊김 (믿는 기기 표시는 남음)
    const now = Math.floor(Date.now() / 1000);
    d1(`INSERT INTO login_fails (ip_hash, t) SELECT 'attacker' || value, ${now} FROM json_each('[${Array.from({ length: 101 }, (_, i) => i).join(',')}]')`);
    const freshCtx = await b.newContext({ userAgent: UA, extraHTTPHeaders: { 'CF-Connecting-IP': '198.51.100.22' } });
    const fresh = await (await freshCtx.request.post(B + '/login', { form: { password: PW2, next: '/' }, maxRedirects: 0 })).text();
    check('전체 잠금 중: 처음 쓰는 브라우저는 맞는 비밀번호도 잠김', fresh.includes('로그인 시도가 너무 많습니다'));
    await freshCtx.close();
    await T.goto(B + '/login'); await T.fill('input[name=password]', PW2); await Promise.all([T.waitForNavigation(), T.click('button[type=submit]')]);
    check('전체 잠금 중: 믿는 기기는 로그인됨', new URL(T.url()).pathname !== '/login', `${T.url()} ${((await T.content()).match(/class="error">([^<]*)/) || [])[1] || ''} ${(await tc.cookies()).map((x) => x.name + ':' + x.path).join(',')}`);
    // 글쓰기 화면에서 저장하지 않은 글이 있는데 로그아웃: 먼저 묻고, 취소하면 그대로(초안도 그대로).
    // 확인하면 "나가시겠습니까?"는 다시 묻지 않고, 편집기가 떠나면서 초안을 다시 써 넣지도 않음.
    // 같은 브라우저의 다른 글쓰기 탭도 임시 저장을 멈추고 안내함 (로그아웃 뒤에 초안을 다시 써 넣지 않게)
    {
      const dialogs = [];
      let answer = false;
      T.on('dialog', (d) => { dialogs.push(d.type()); answer ? d.accept() : d.dismiss(); });
      const T2 = await tc.newPage();
      await T2.goto(B + '/write?cat=' + DIARY);
      await T2.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
      await T2.evaluate(() => { const ed = tinymce.get('editor-area'); ed.setContent('<p>다른 탭의 비밀 본문</p>'); ed.setDirty(true); });
      await T.goto(B + '/write');
      await T.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
      await T.fill('input[name=title]', '공용 PC 비밀 글');
      // HTML 탭에서 고쳐도 "저장하지 않은 내용"으로 봄
      await T.click('.editor-tabs [data-mode=html]');
      await T.fill('#html-source', '<p>공용 PC 비밀 본문</p>');
      await T.waitForFunction(() => tinymce.get('editor-area').getContent().includes('공용 PC 비밀 본문'), null, { timeout: 10000 }); // (1.5초 뒤 편집기로 옮겨 넣음)
      check('HTML 탭에서 고친 내용도 저장하지 않은 내용으로 보고 편집기 임시 저장에 들어감', await T.evaluate(() => { const ed = tinymce.get('editor-area'); return ed.isDirty() && ed.getContent().includes('공용 PC 비밀 본문'); }));
      await T.evaluate(() => tinymce.get('editor-area').plugins.autosave.storeDraft());
      await T.click('#admin-gear');
      await T.click('#admin-drop button[type=submit]');
      await T.waitForTimeout(500);
      const kept = await T.evaluate(() => Object.keys(localStorage).filter((k) => /^site-draft-/.test(k)));
      check('저장 안 한 글이 있으면 로그아웃 전에 물음 → 취소하면 그대로(초안도 남음)', dialogs.join() === 'confirm' && new URL(T.url()).pathname === '/write' && kept.length > 0, `${dialogs} ${T.url()} ${kept}`);
      answer = true; dialogs.length = 0;
      if (!(await T.locator('#admin-drop button[type=submit]').isVisible())) await T.click('#admin-gear'); // (취소한 뒤에도 문 아이콘이 펼쳐져 있으면 그대로)
      await Promise.all([T.waitForNavigation(), T.click('#admin-drop button[type=submit]')]);
      const drafts = await T.evaluate(() => Object.keys(localStorage).filter((k) => /^site-draft-/.test(k)));
      check('확인하면 로그아웃 → "나가시겠습니까?"는 다시 묻지 않고, 초안이 다시 저장되지 않음', dialogs.join() === 'confirm' && drafts.length === 0, `${dialogs} ${drafts}`);
      // 다른 탭의 자동 저장(20초마다·떠날 때 모두 같은 storeDraft)이 "저장 안 됨" 상태에서 돌아도 남지 않음
      await T2.evaluate(() => { const ed = tinymce.get('editor-area'); ed.setDirty(true); ed.plugins.autosave.storeDraft(); });
      const t2 = await T2.evaluate(() => [Object.keys(localStorage).filter((k) => /^site-draft-/.test(k)), !!document.querySelector('main .logout-note'), tinymce.get('editor-area').isDirty()]);
      check('다른 글쓰기 탭도 임시 저장을 멈추고 안내 (로그아웃 뒤 초안이 다시 생기지 않음, 창을 닫으면 경고는 남음)', t2[0].length === 0 && t2[1] && t2[2], JSON.stringify(t2));
      await T2.waitForTimeout(5500); // (「작성 중」 표식은 5초마다 다시 씀)
      const alive = await T2.evaluate(() => Object.keys(localStorage).filter((k) => /^site-draft-/.test(k)));
      check('로그아웃 뒤 다른 글쓰기 탭이 「작성 중」 표식을 다시 쓰지 않음 (다시 로그인해 새 글을 열 때 쓰는 중인 칸으로 오인하지 않게)', alive.length === 0, alive.join());
      // 다시 로그인한 새 탭이 같은 칸에 표식을 쓴 뒤 로그아웃한 탭이 되살아나거나(뒤로 가기 캐시) 닫혀도, 남의 표식은 지우지 않음
      const other = await T2.evaluate(() => {
        const k = document.getElementById('write-form').dataset.draftKey + '-alive';
        const v = 'othertab:' + Date.now() + ':';
        localStorage.setItem(k, v);
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        const afterShow = localStorage.getItem(k);
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        const afterHide = localStorage.getItem(k);
        localStorage.removeItem(k);
        return [afterShow === v, afterHide === v];
      });
      check('로그아웃한 글쓰기 탭은 다른 탭의 「작성 중」 표식을 지우지 않음 (되살아날 때·닫힐 때)', other[0] && other[1], JSON.stringify(other));
      // 그 탭에서 저장을 누르면: 보내지 않고 알림 (보내면 로그인 화면·오류로 가서 쓰던 글을 되살릴 수 없음)
      let blocked = '';
      T2.once('dialog', (d) => { blocked = d.message(); d.accept(); });
      await T2.fill('input[name=title]', '다른 탭의 글'); // (빈 제목이면 브라우저가 보내기 전에 막음)
      await Promise.all([T2.waitForEvent('dialog'), T2.evaluate(() => { setTimeout(() => document.getElementById('write-form').requestSubmit(), 0); })]);
      check('다른 탭에서 로그아웃한 뒤 저장을 누르면 보내지 않고 알림 (쓰던 글은 화면에 그대로)', /다른 탭에서 로그아웃/.test(blocked) && new URL(T2.url()).pathname === '/write' && (await T2.evaluate(() => tinymce.get('editor-area').getContent())).includes('다른 탭의 비밀 본문'), `${blocked} ${T2.url()}`);
      await T2.close();
      T.removeAllListeners('dialog');
      await T.goto(B + '/login'); await T.fill('input[name=password]', PW2); await Promise.all([T.waitForNavigation(), T.click('button[type=submit]')]);
    }
    // 되살린 예전 본문: 이 브라우저에 남은 임시 저장본이므로 로그아웃하면 묻고, 취소하면 그대로
    // (화면은 "저장 안 됨"으로 두지 않음: 열 때마다 "나가시겠습니까?"가 뜨고 다시 저장되어 사라지지 않으므로)
    {
      await T.evaluate(() => { localStorage.setItem('site-draft-new-draft', '<p>되살릴 본문</p>'); localStorage.setItem('site-draft-new-time', String(Date.now())); });
      await T.goto(B + '/write');
      await T.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized && tinymce.get('editor-area').getContent().includes('되살릴 본문'));
      await T.waitForSelector('#write-form .notice[role=status]');
      const drNote = await T.waitForFunction(() => (document.querySelector('#write-form .notice.draft-note') || {}).textContent, null, { timeout: 5000 }).then((h) => h.jsonValue()).catch(() => '');
      check('예전 본문을 불러오면 짧은 안내 ("임시 저장글을 불러왔습니다.")', drNote === '임시 저장글을 불러왔습니다.', drNote);
      const dirtyNow = await T.evaluate(() => tinymce.get('editor-area').isDirty());
      let msg = '';
      T.once('dialog', (d) => { msg = d.message(); d.dismiss(); });
      await T.click('#admin-gear'); await Promise.all([T.waitForEvent('dialog'), T.click('#admin-drop button[type=submit]')]);
      check('되살린 예전 본문: 로그아웃 전에 남은 임시 저장본(1개)으로 물음 (취소하면 그대로, 화면은 "저장 안 됨"으로 두지 않음)', !dirtyNow && /남아 있는 임시 저장글과 저장하지 못한 내용.*\(1개\)/.test(msg) && !/등록·저장하지 않은/.test(msg) &&
        new URL(T.url()).pathname === '/write' && (await T.evaluate(() => localStorage.getItem('site-draft-new-draft'))) !== null, `${dirtyNow} ${msg}`);
      // 본문을 다 지우면 그 임시 저장본도 지움 (다음에 열 때 또 되살아나지 않게)
      await T.evaluate(() => { const ed = tinymce.get('editor-area'); ed.setContent(''); ed.undoManager.add(); ed.fire('change'); });
      check('본문을 다 지우면 임시 저장본도 지움', (await T.evaluate(() => localStorage.getItem('site-draft-new-draft'))) === null);
      // HTML 탭에서 다 지워도 같음 (먼저 본문을 넣고 임시 저장본을 만든 뒤 지움)
      await T.evaluate(() => { const ed = tinymce.get('editor-area'); ed.setContent('<p>HTML 탭에서 지울 본문</p>'); ed.setDirty(true); ed.plugins.autosave.storeDraft(); });
      check('(준비) 임시 저장본이 있음', (await T.evaluate(() => localStorage.getItem('site-draft-new-draft'))) !== null);
      await T.click('.editor-tabs [data-mode=html]');
      await T.fill('#html-source', '');
      await T.click('.editor-tabs [data-mode=visual]');
      check('HTML 탭에서 본문을 다 지워도 임시 저장본을 지움', (await T.evaluate(() => localStorage.getItem('site-draft-new-draft'))) === null);
      await T.evaluate(() => { tinymce.get('editor-area').setDirty(false); localStorage.removeItem('site-draft-new-time'); });
      // 사진 넣기 방식(화면 설정)만 바꾸면 "저장하지 않은 내용"이 아님
      await T.selectOption('#img-mode', '1920');
      msg = '';
      const onImg = (d) => { msg = d.message(); d.accept(); };
      T.on('dialog', onImg);
      if (!(await T.locator('#admin-drop button[type=submit]').isVisible())) await T.click('#admin-gear');
      await Promise.all([T.waitForNavigation(), T.click('#admin-drop button[type=submit]')]);
      T.off('dialog', onImg);
      check('사진 넣기 방식만 바꾸면 로그아웃할 때 "저장하지 않은 내용"으로 묻지 않음', !/저장하지 않은 내용/.test(msg), msg);
      await T.goto(B + '/login'); await T.fill('input[name=password]', PW2); await Promise.all([T.waitForNavigation(), T.click('button[type=submit]')]);
      await T.evaluate(() => localStorage.setItem('imgMode', 'webp'));
      // 누르기만 하는 편집(프로필 항목 지우기)도 "고친 것": 로그아웃 전에 물음
      await T.goto(B + '/about/edit');
      await T.click('[data-list="likes"] .pe-row .pe-btns button[data-act="del"]');
      msg = '';
      T.once('dialog', (d) => { msg = d.message(); d.dismiss(); });
      await T.click('#admin-gear'); await Promise.all([T.waitForEvent('dialog'), T.click('#admin-drop button[type=submit]')]);
      check('누르기만 하는 편집(프로필 항목 지우기)도 로그아웃 전에 물음', /저장하지 않은 내용/.test(msg) && new URL(T.url()).pathname === '/about/edit', msg);
      // 아무것도 안 고쳤으면 묻지 않음
      await T.goto(B + '/settings');
      let asked = false;
      const onD = (d) => { asked = true; d.dismiss(); };
      T.on('dialog', onD);
      await T.click('#admin-gear'); await Promise.all([T.waitForNavigation(), T.click('#admin-drop button[type=submit]')]);
      T.off('dialog', onD);
      check('고친 것도 남은 임시 저장본도 없으면 묻지 않고 로그아웃', !asked && !(await T.locator('#admin-gear').count()), String(asked));
      await T.goto(B + '/login'); await T.fill('input[name=password]', PW2); await Promise.all([T.waitForNavigation(), T.click('button[type=submit]')]);
    }
    // 다른 탭이 페이지를 열어도, 1시간 안에 남긴 되살리기용 입력(다른 탭의 저장 실패분)은 지우지 않음. 1시간 지난 것만 지움
    await T.evaluate(() => {
      localStorage.setItem('site-draft-new-fields', JSON.stringify({ at: Date.now(), title: '다른 탭에서 쓰던 글' }));
      localStorage.setItem('unsaved-profile', JSON.stringify({ at: Date.now() - 2 * 3600e3, data: {} }));
      localStorage.setItem('unsaved-settings', '깨진 값');
    });
    await T.goto(B + '/list');
    const swept = await T.evaluate(() => [!!localStorage.getItem('site-draft-new-fields'), localStorage.getItem('unsaved-profile'), localStorage.getItem('unsaved-settings')]);
    check('되살리기용 입력: 1시간 안의 것은 남기고(다른 탭 것 포함) 지난 것·깨진 것만 지움', swept[0] === true && swept[1] === null && swept[2] === null, JSON.stringify(swept));
    // 이 기기에서 로그아웃하면 이 브라우저에 남긴 글 임시 저장본·되살리기용 입력도 지움 (공용 PC 대비)
    await T.goto(B + '/');
    await T.evaluate(() => { localStorage.setItem('site-draft-new-draft', '<p>비공개 초안</p>'); localStorage.setItem('unsaved-profile', '{}'); localStorage.setItem('theme', 'dark'); });
    await T.click('#admin-gear');
    // 이 브라우저에 남은 임시 저장본이 있으면 함께 지워진다고 먼저 알려 줌 (다른 글의 것이어도)
    let leftMsg = '';
    T.once('dialog', (d) => { leftMsg = d.message(); d.accept(); });
    const byeRes = T.waitForResponse((res) => new URL(res.url()).pathname === '/logout');
    await Promise.all([T.waitForNavigation(), T.click('#admin-drop button[type=submit]')]);
    {
      // (새 브라우저: 저장 공간이 빈 상태. site.js 를 막아도 페이지 맨 앞 스크립트만으로 되돌리는지)
      const kc = await b.newContext({ userAgent: UA });
      await kc.addCookies([{ name: 'site_keep', value: encodeURIComponent(JSON.stringify({ theme: 'dark' })), url: B }]);
      const P = await kc.newPage();
      await P.route('**/assets/site.js*', (route) => route.abort());
      await P.goto(B + '/list');
      check('로그아웃 직후 첫 화면: 페이지 맨 앞에서 다크 모드를 바로 되돌림 (깜빡이지 않게)', (await P.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark');
      await kc.close();
    }
    check('로그아웃 응답이 브라우저 저장 공간 비우기를 지시 (다음 화면이 뜨기 전에 창을 닫아도 지워지게)', (await (await byeRes).allHeaders())['clear-site-data'] === '"storage"');
    check('남은 임시 저장본이 있으면 로그아웃 전에 개수와 함께 알림', /남아 있는 임시 저장글과 저장하지 못한 내용.*\(2개\)/.test(leftMsg), leftMsg);
    const left = await T.evaluate(() => [localStorage.getItem('site-draft-new-draft'), localStorage.getItem('unsaved-profile'), localStorage.getItem('theme')]);
    check('로그아웃: 이 브라우저의 글 임시 저장본·되살리기용 입력을 지움 (화면 설정은 그대로)', left[0] === null && left[1] === null && left[2] === 'dark', JSON.stringify(left));
    // 로그아웃이 실패하면(화면이 오래되어 보안 토큰이 안 맞음) 아무것도 지우지 않음
    await T.goto(B + '/login'); await T.fill('input[name=password]', PW2); await Promise.all([T.waitForNavigation(), T.click('button[type=submit]')]);
    await T.goto(B + '/list');
    await T.evaluate(() => { localStorage.setItem('site-draft-new-draft', '<p>남아야 할 초안</p>'); document.querySelector('#admin-drop input[name=csrf]').value = 'stale'; });
    await T.click('#admin-gear');
    T.once('dialog', (d) => d.accept());
    await Promise.all([T.waitForNavigation(), T.click('#admin-drop button[type=submit]')]);
    check('로그아웃이 실패하면(오래된 화면) 임시 저장본을 지우지 않음', (await T.evaluate(() => localStorage.getItem('site-draft-new-draft'))) === '<p>남아야 할 초안</p>' && (await T.content()).includes('로그아웃하지 못했습니다. 새로고침한 뒤 재시도해 주세요.'));
    // 주소(링크)만으로는 정리되지 않음 (예전의 /#loggedout 같은 주소를 눌러도 그대로)
    await T.goto(B + '/#loggedout'); await T.goto(B + '/?x=1#loggedout');
    check('링크만으로는 임시 저장본을 지우지 않음', (await T.evaluate(() => localStorage.getItem('site-draft-new-draft'))) === '<p>남아야 할 초안</p>');
    // 이미 로그인이 끊긴 상태(다른 기기에서 모두 로그아웃 등)에서 문 아이콘을 눌러도 이 브라우저는 정리
    await T.goto(B + '/list');
    await tc.clearCookies(); await tc.addCookies([trustCookie]); // 로그인만 끊김 (화면의 문 아이콘은 그대로)
    await T.click('#admin-gear');
    T.once('dialog', (d) => d.accept());
    await Promise.all([T.waitForNavigation(), T.click('#admin-drop button[type=submit]')]);
    check('로그인이 이미 끊긴 채 로그아웃해도 이 브라우저의 임시 저장본을 지움', (await T.evaluate(() => localStorage.getItem('site-draft-new-draft'))) === null);
    await T.goto(B + '/login'); await T.fill('input[name=password]', PW2); await Promise.all([T.waitForNavigation(), T.click('button[type=submit]')]);
    // 설정의 "이 기기 포함 모두 로그아웃"도 같음
    await T.evaluate(() => { localStorage.setItem('site-draft-new-draft', '<p>또 다른 초안</p>'); });
    await T.goto(B + '/settings#manage'); await T.click('#sub-security');
    // (실제로 보내면 다른 시험의 로그인까지 모두 끊기므로, 요청은 서버에 보내지 않고 브라우저 쪽 정리만 확인)
    await T.route('**/settings/logout-all', (route) => route.fulfill({ status: 303, headers: { Location: B + '/', 'Set-Cookie': 'site_bye=1; Path=/; Max-Age=120' } }));
    T.once('dialog', (d) => d.accept());
    await Promise.all([T.waitForNavigation(), T.click('button[name=keep_this][value="0"]')]);
    await T.unroute('**/settings/logout-all');
    check('"이 기기 포함 모두 로그아웃"도 이 브라우저의 임시 저장본을 지움', (await T.evaluate(() => localStorage.getItem('site-draft-new-draft'))) === null);
    await tc.close();
    d1('DELETE FROM login_fails');
  }
  d1('DELETE FROM login_fails');

  // ---------- 21. 무료 한도 아끼기: 글 수 저장 · 공개 사진 서버 보관 · robots.txt ----------
  const counted = () => { try { return JSON.parse(d1("SELECT v FROM settings WHERE k = 'post_counts'"))[0].results[0].v || ''; } catch { return ''; } };
  const allNum = async () => { await V.goto(B + '/list'); return [await text(V, '.gnb a:first-child .gnb-n'), await text(V, '.list-head .count')]; };
  const [n0, l0] = await allNum();
  check('글 수를 세어 둠 (화면마다 글 전체를 다시 세지 않음)', counted().includes('rows') && n0 === l0, `${n0}/${l0} ${counted().slice(0, 60)}`);
  const tmpId = await write(DIARY, { title: '글 수 시험' }, '<p>잠깐</p>');
  const [n1, l1] = await allNum();
  check('새 글이 메뉴·목록 글 수에 바로 반영', Number(n1) === Number(n0) + 1 && n1 === l1, `${n0} → ${n1} / ${l1}`);
  await A.goto(B + '/post?id=' + tmpId);
  await A.evaluate(async ([id, t]) => { const fd = new FormData(); fd.append('csrf', t); fd.append('id', id); await fetch('/delete', { method: 'POST', body: fd }); }, [String(tmpId), await csrf()]);
  const [n2, l2] = await allNum();
  check('글을 지우면 글 수도 바로 반영', n2 === n0 && l2 === l0, `${n1} → ${n2} / ${l2}`);
  // 세어 둔 값이 틀어져도(직접 DB 를 고친 경우 등) 1시간이 지나면 다시 셈
  d1(`UPDATE settings SET v = '{"at":1,"rows":[]}' WHERE k = 'post_counts'`);
  const [n3] = await allNum();
  check('오래된 글 수는 다시 셈 (1시간)', n3 === n0, `${n3}`);

  // 공개 사진(게임 글): 한 번 나간 뒤에는 Cloudflare 서버 보관본으로 바로 (브라우저에는 그대로 1년)
  const ph1 = await V.request.get(B + up.j.location);
  const ph2 = await V.request.get(B + up.j.location);
  check('공개 사진: 서버 보관본으로 바로 나감', ph2.status() === 200 && ph2.headers()['x-site-cache'] === 'hit' && /max-age=31536000/.test(ph2.headers()['cache-control'] || '')
    && Buffer.from(await ph2.body()).equals(Buffer.from(await ph1.body())) && /sandbox/.test(ph2.headers()['content-security-policy'] || ''), `${ph1.headers()['x-site-cache']} → ${ph2.headers()['x-site-cache']}`);
  // (앞의 비공개 글은 "글 삭제" 시험에서 지웠으므로 새로 만듦)
  await A.goto(B + '/write?cat=' + DIARY);
  const up3 = await upload(FX('clean.png'), 'image/png');
  await write(DIARY, { title: '비밀 일기 2', private: true }, `<p>비공개</p><p><img src="${up3.j.location}"></p>`);
  await A.request.get(B + up3.j.location);
  const pa2 = await A.request.get(B + up3.j.location);
  const pv2 = await V.request.get(B + up3.j.location);
  check('비공개 글 사진은 서버에 보관하지 않음 (방문자는 계속 404)', pa2.status() === 200 && pa2.headers()['x-site-cache'] === undefined && pv2.status() === 404);
  const rb = await (await V.request.get(B + '/robots.txt')).text();
  check('robots.txt: 관리자 화면·검색 결과는 긁지 않게', rb.includes('Disallow: /settings') && rb.includes('Disallow: /*?q='));
  const rbGroup = (ua) => { const m = rb.split(/\n\s*\n/).find((g) => g.split('\n').includes('User-agent: ' + ua)); return m || ''; };
  check('robots.txt: AI 학습 봇은 전부 막고, 검색 봇·Claude-User는 관리자 화면만 막음',
    ['GPTBot', 'CCBot', 'ClaudeBot', 'anthropic-ai', 'Google-Extended', 'Applebot-Extended', 'Bytespider', 'meta-externalagent', 'Amazonbot'].every((u) => /\nDisallow: \/\n?$/.test(rbGroup(u)))
    && rbGroup('*').includes('Content-Signal: search=yes, ai-train=no')
    && rbGroup('Claude-User').includes('Allow: /\n') && rbGroup('Claude-User').includes('Disallow: /settings') && !/\nDisallow: \/\n/.test(rbGroup('Claude-User'))
    && rbGroup('Claude-User').split('\n').filter((l) => l.startsWith('Disallow')).join() === rbGroup('*').split('\n').filter((l) => l.startsWith('Disallow')).join(), rb.slice(0, 200));

  // ---------- 22. 회차가 하나도 안 남은 작품의 정보는 정리 (표지 사진이 계속 '사용 중'으로 남지 않게) ----------
  const keepInfo = () => d1("SELECT COUNT(*) AS n FROM series_info WHERE name = '은빛 도서관의 사서'");
  // 글 삭제: 회차가 없는 작품 정보만 지우고, 회차가 남은 작품 정보는 그대로
  d1(`INSERT INTO series_info (category, name, synopsis) VALUES ('${DIARY}', '고아 작품', '남으면 안 됨')`);
  const delDate = Number(/"id": (\d+)/.exec(d1("SELECT id FROM posts WHERE title = '날짜 시험'"))[1]);
  const delMe = await write(DIARY, { title: '지울 글' }, '<p>x</p>');
  await A.goto(B + '/post?id=' + delMe);
  A.once('dialog', (d) => d.accept());
  await Promise.all([A.waitForNavigation(), A.click('.admin-links .link-btn')]);
  check('글 삭제 → 회차 없는 작품 정보 정리, 회차 남은 작품 정보는 유지',
    /"n": 0/.test(d1("SELECT COUNT(*) AS n FROM series_info WHERE name = '고아 작품'")) && /"n": 1/.test(keepInfo()));
  // 글 수정: 회차가 다른 작품(여기서는 작품 없음)으로 옮겨져 원래 작품에 회차가 안 남으면 그 작품 정보 정리
  d1(`UPDATE posts SET series = '옮길 작품' WHERE id = ${delDate}; INSERT INTO series_info (category, name, synopsis) VALUES ('${DIARY}', '옮길 작품', 'x')`);
  await A.goto(B + '/write?id=' + delDate);
  await A.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
  await Promise.all([A.waitForNavigation(), A.click('.write-bar button[type=submit]')]);
  check('글 수정으로 작품에서 빠짐 → 그 작품 정보 정리',
    /"n": 0/.test(d1("SELECT COUNT(*) AS n FROM series_info WHERE name = '옮길 작품'")) && /"n": 1/.test(keepInfo()));

  // ---------- 22-2. 스포일러: 글 화면에서는 가리고, 요약문·검색·썸네일에는 막대만 ----------
  {
    const edReady = () => A.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized);
    await A.goto(B + '/write?cat=' + DIARY);
    await edReady();
    await A.evaluate(() => tinymce.get('editor-area').setContent('<p>SPOILERSECRET7</p>'));
    await A.frameLocator('.tox-edit-area iframe').locator('p').first().dblclick(); // 단어 선택 → 선택 막대
    await A.click('.tox-pop .tox-tbtn[aria-label="스포일러 내용을 회색 막대로 가리고, 클릭 시 보입니다."]');
    const made = await A.evaluate(() => tinymce.get('editor-area').getContent());
    check('스포일러: 선택 막대의 버튼으로 넣음', made.includes('<span class="spoiler">SPOILERSECRET7</span>'), made);
    const tb = await A.evaluate(() => {
      const r = tinymce.get('editor-area').ui.registry.getAll();
      return ['spoiler', 'fold', 'multiupload', 'fontweight'].map((k) => [k, r.buttons[k].icon, r.buttons[k].text || '', r.buttons[k].tooltip || '', !!r.icons[r.buttons[k].icon]].join(':')).join(' | ');
    });
    check('툴바: 스포일러·접기·사진 여러 장·굵기 버튼은 글자 없이 아이콘만, 설명(tooltip)은 남음',
      tb === 'spoiler:spoiler::스포일러 내용을 회색 막대로 가리고, 클릭 시 보입니다.:true | fold:accordion-toggle::내용 접기/펼치기:true | multiupload:gallery::이미지 여러 장 한번에 올리기:true | fontweight:fontweight::글자 굵기:true', tb);
    const fw = await A.evaluate(() => {
      const w = (sel) => { const el = document.querySelector(sel); return el ? el.getBoundingClientRect().width : -1; };
      return [w('.editor-wrap .tox-tbtn--bespoke[aria-label^="글자 크기 "] .tox-tbtn__select-label'), w('.editor-wrap .tox-tbtn--bespoke[aria-label^="글꼴 "] .tox-tbtn__select-label')];
    });
    check('툴바: 글자 크기 칸이 글꼴 칸보다 좁음', fw[0] > 0 && fw[1] > 0 && fw[0] < fw[1] * 0.7, fw.join(' / '));

    // 편집기 안내 문구: 언어 팩 + 덮어쓴 문구. 글쓰기와 첫 페이지 편집 모두
    const koOf = (p) => p.evaluate(() => {
      const I = tinymce.util.I18n;
      return [I.getCode(), I.translate('Redo'), I.translate('Insert/Edit Image'), I.translate('Source'), document.querySelector('.editor-wrap .tox-tbtn[aria-label="다시 실행"]') ? '버튼' : '없음'].join('|');
    });
    const koWrite = await koOf(A);
    const kc = await b.newContext({ storageState: await A.context().storageState(), userAgent: UA, viewport: { width: 1300, height: 900 } });
    const K = await kc.newPage(); watch(K, '한국어');
    const kReady = () => K.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized, null, { timeout: 20000 });
    await K.goto(B + '/home/edit'); await kReady();
    const koHome = await koOf(K);
    check('편집기 안내 문구가 한국어 (글쓰기·첫 페이지 편집)', koWrite === 'ko_KR|다시 실행|이미지 삽입/편집|주소|버튼' && koHome === koWrite, koWrite + ' / ' + koHome);
    // 접기를 누르면 나오는 버튼과 표 크기 칸
    await K.goto(B + '/write'); await kReady();
    await K.evaluate(() => tinymce.get('editor-area').setContent('<details class="mce-accordion" open="open"><summary>제목</summary><p>속</p></details><p>끝</p>'));
    await K.frameLocator('.tox-edit-area iframe').locator('details p').click();
    await K.waitForSelector('.tox-pop .tox-tbtn');
    const foldBtns = await K.$$eval('.tox-pop .tox-tbtn', (l) => l.map((x) => x.getAttribute('aria-label')).join('|'));
    if (!(await K.locator('.tox-tbtn[aria-label="표"]').isVisible().catch(() => false))) await K.click('.tox-tbtn[aria-label="도구 더 보기"]');
    await K.click('.tox-tbtn[aria-label="표"]');
    await K.locator('.tox-collection__item', { hasText: '표' }).first().hover();
    await K.waitForSelector('.tox-insert-table-picker');
    const cell = await K.evaluate(() => { const c = document.querySelectorAll('.tox-insert-table-picker > [role="button"]')[12]; const id = c.getAttribute('aria-labelledby'); return c.getAttribute('aria-label') || (id && document.getElementById(id) || {}).textContent; });
    check('편집기: 접기 버튼·표 크기 칸 이름도 한국어', foldBtns === '접기 / 펼치기|접기 영역 삭제' && cell === '3열 2행', foldBtns + ' / ' + cell);
    // 색 버튼과 색 직접 고르기 창
    await K.keyboard.press('Escape'); await K.keyboard.press('Escape');
    const colorBtns = await K.$$eval('.tox-split-button', (l) => l.map((x) => x.getAttribute('aria-label') || (x.querySelector('[aria-label]') || x).getAttribute('aria-label')).filter((x) => /색|color/i.test(x)).join('|'));
    await K.locator('.tox-split-button__chevron').first().click();
    await K.click('.tox-swatches__picker-btn');
    const sv = await K.locator('.tox-dialog [aria-valuetext]').first().getAttribute('aria-valuetext');
    check('편집기: 색 버튼·색 고르기 창 이름도 한국어', colorBtns === '글자 색 검은색|배경 색 검은색' && /^채도 [\d.]+%, 밝기 [\d.]+%$/.test(sv), colorBtns + ' / ' + sv);
    await K.click('.tox-dialog [aria-label="닫기"]');
    await K.evaluate(() => { const ed = tinymce.get('editor-area'); ed.setContent(''); ed.setDirty(false); });
    await kc.route('**/langs/ko_KR.js*', (route) => route.abort());
    await K.goto(B + '/write'); await kReady().catch(() => {});
    const noPack = await K.evaluate(() => {
      const ed = tinymce.get('editor-area');
      if (!ed || !ed.initialized) return '안 열림';
      ed.setContent('<p>글</p>');
      const r = ed.getContent() + '|' + tinymce.util.I18n.translate('Redo') + '|' + tinymce.util.I18n.translate('Bold');
      ed.setContent(''); ed.setDirty(false);
      return r;
    });
    check('언어 팩을 못 불러와도 편집기는 열림', noPack === '<p>글</p>|다시 실행|Bold', noPack);
    await kc.close();

    const iA = (await upload(FX('clean.png'), 'image/png')).j.location;
    const iB = (await upload(FX('clean.jpg'), 'image/jpeg')).j.location;
    const nameOf = (u) => u.split('/').pop().replace(/\.\w+$/, '');
    const html = `<p>스포공개문장 <span class="spoiler">SPOILERSECRET7 <span style="color: red;">빨강</span></span> 끝</p>`
      + `<p><span class="spoiler"><img src="${iB}" alt=""></span></p><p><img src="${iA}" alt=""></p>`
      + '<p><span class=spoiler>UNQUOTEDSEC</span> <span class="spoiler">바깥 <span class="spoiler">INNERSEC</span></span></p>'
      + '<p><a href="/list?cat=' + DIARY + '">링크 <span class="spoiler">LINKSEC</span></a></p>';
    const spUrl = await A.evaluate(async ([cat, content]) => {
      const fd = new FormData();
      fd.append('csrf', document.querySelector('input[name=csrf]').value);
      fd.append('category', cat); fd.append('title', '스포일러 시험'); fd.append('content', content);
      return (await fetch('/write', { method: 'POST', body: fd })).url;
    }, [DIARY, html]);
    const spId = Number(new URL(spUrl).searchParams.get('id'));
    const row = d1(`SELECT thumb, excerpt FROM posts WHERE id = ${spId}`);
    check('스포일러: 썸네일은 가리지 않은 사진, 요약문엔 가린 글자 없음',
      row.includes(nameOf(iA)) && !row.includes(nameOf(iB)) && row.includes('■■■■■') && !/SPOILERSECRET7|UNQUOTEDSEC|INNERSEC/.test(row), row.replace(/\s+/g, ' ').slice(0, 300));

    await V.goto(B + '/post?id=' + spId);
    const og = await V.locator('meta[property="og:image"]').getAttribute('content').catch(() => '');
    const desc = await V.locator('meta[name=description]').getAttribute('content');
    check('스포일러: og:image·설명에도 새지 않음', !String(og).includes(nameOf(iB)) && desc.includes('■■■■■') && !desc.includes('SPOILERSECRET7'), og + ' | ' + desc);
    const sp1 = V.locator('.entry .spoiler').first();
    const look = () => sp1.evaluate((el) => {
      const r = el.querySelector('span'), cs = getComputedStyle(el), ci = getComputedStyle(r);
      return { open: el.classList.contains('open'), hid: cs.color === cs.backgroundColor && ci.color === cs.backgroundColor, sel: cs.userSelect };
    });
    const l0 = await look();
    await sp1.click(); const l1 = await look();
    await sp1.click(); const l2 = await look();
    check('스포일러: 처음엔 가림(안쪽 색 글자도), 누르면 보이고 다시 누르면 가림',
      !l0.open && l0.hid && l0.sel === 'none' && l1.open && !l1.hid && !l2.open && l2.hid, JSON.stringify([l0, l1, l2]));
    await sp1.focus(); await V.keyboard.press('Enter');
    const l3 = await look();
    await sp1.click(); await sp1.click(); // 마우스로 다시 엶 (키보드로 연 동안은 tabindex 가 남아 크롬에서 드래그 선택이 안 됨)
    const box = await sp1.boundingBox();
    await V.mouse.move(box.x + 2, box.y + box.height / 2); await V.mouse.down();
    await V.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 5 }); await V.mouse.up();
    const l4 = await look();
    check('스포일러: Enter 로 열리고, 열린 채 드래그로 글자를 골라도 닫히지 않음', l3.open && l4.open, JSON.stringify([l3, l4]));

    const imgB = V.locator(`.entry img[src*="${nameOf(iB)}"]`), imgA = V.locator(`.entry img[src*="${nameOf(iA)}"]`);
    await imgA.click(); await V.waitForSelector('.lightbox.open');
    await V.keyboard.press('ArrowLeft');
    const lbSrc = await V.locator('.lightbox img').getAttribute('src');
    await V.keyboard.press('Escape');
    check('스포일러: 가린 사진은 크게 보기에서 넘겨도 안 나옴', !lbSrc.includes(nameOf(iB)), lbSrc);
    await imgB.click();
    const p1 = await V.evaluate(() => [!!document.querySelector('.lightbox.open'), document.querySelectorAll('.entry .spoiler')[1].classList.contains('open')].join());
    await imgB.click(); await V.waitForSelector('.lightbox.open');
    const p2 = await V.evaluate(() => [document.querySelector('.lightbox img').getAttribute('src'), document.querySelectorAll('.entry .spoiler')[1].classList.contains('open')].join());
    await V.keyboard.press('Escape');
    check('스포일러: 사진만 든 스포일러는 처음 누르면 열기만, 다시 누르면 크게 보기', p1 === 'false,true' && p2.includes(nameOf(iB)) && p2.endsWith(',true'), p1 + ' | ' + p2);
    await V.locator('.entry .spoiler:has-text("바깥")').first().click();
    const nest = await V.evaluate(() => Array.prototype.slice.call(document.querySelectorAll('.entry .spoiler')).slice(3, 5).map((x) => x.classList.contains('open')).join());
    check('스포일러: 겹친 스포일러는 함께 열림', nest === 'true,true', nest);
    await V.reload();
    await imgB.focus(); await V.keyboard.press('Enter');
    const kb = await V.evaluate(() => [!!document.querySelector('.lightbox.open'), document.querySelectorAll('.entry .spoiler')[1].classList.contains('open')].join());
    check('스포일러: 가린 사진에 Tab 으로 가서 Enter → 스포일러가 열림', kb === 'false,true', kb);
    const linkSp = V.locator('.entry a .spoiler');
    await linkSp.click();
    const stay = V.url();
    await Promise.all([V.waitForNavigation(), linkSp.click()]);
    check('스포일러: 링크 안의 스포일러는 처음엔 열기만, 열린 뒤 누르면 링크로 이동', /\/post\?id=/.test(stay) && /\/list\?cat=/.test(V.url()), stay + ' → ' + V.url());

    // 크게 보기 확대: 본문이 작은 사진(srcset)을 골랐어도, 확대하는 순간엔 원본으로
    const zS = (await upload(FX('clean.webp'), 'image/webp')).j.location;
    const zL = (await upload(FX('progressive.jpg'), 'image/jpeg')).j.location;
    const zUrl = await A.evaluate(async ([cat, content]) => {
      const fd = new FormData();
      fd.append('csrf', document.querySelector('input[name=csrf]').value);
      fd.append('category', cat); fd.append('title', '확대 시험'); fd.append('content', content);
      return (await fetch('/write', { method: 'POST', body: fd })).url;
    }, [DIARY, `<p><img src="${zL}" srcset="${zS} 760w, ${zL} 4000w" sizes="760px" alt=""></p><p><img src="${iA}" alt=""></p>`]);
    await V.goto(zUrl);
    const zImg = V.locator('.entry img').first();
    await zImg.evaluate((el) => (el.complete ? 0 : new Promise((r) => { el.onload = r; })));
    const picked = await zImg.evaluate((el) => el.currentSrc);
    await zImg.click(); await V.waitForSelector('.lightbox.open');
    const zSrc = () => V.locator('.lightbox img').getAttribute('src');
    const z0 = await zSrc();
    await V.locator('.lightbox img').click();
    const z1 = await zSrc();
    await V.locator('.lightbox img').click();
    await V.keyboard.press('ArrowRight'); await V.keyboard.press('ArrowLeft');
    const z2 = await zSrc();
    await V.keyboard.press('Escape');
    check('크게 보기: 열 때는 본문이 고른 작은 사진, 확대하면 원본, 확대 풀고 넘겼다 오면 다시 작은 사진',
      picked.includes(nameOf(zS)) && z0.includes(nameOf(zS)) && z1.includes(nameOf(zL)) && z2.includes(nameOf(zS)), [picked, z0, z1, z2].join(' | '));

    // 크게 보기 확대 위치: 창보다 작은 사진은 가운데, 큰 쪽은 왼쪽·위 끝부터 끝까지 스크롤, 다시 누르면 원래대로 (PC·휴대폰 크기)
    // 시험 사진은 작아서, 확대한 뒤 사진 크기만 style 로 바꿔 큰 사진을 흉내 냄
    const lbPlace = async (P) => {
      await P.goto(zUrl);
      const im = P.locator('.entry img').nth(1);
      await im.evaluate((el) => (el.complete ? 0 : new Promise((r) => { el.onload = r; })));
      await im.click(); await P.waitForSelector('.lightbox.open');
      await P.locator('.lightbox img').click();
      const out = [];
      for (const [w, h] of [[0, 0], [3000, 100], [100, 3000], [3000, 3000]]) {
        out.push(await P.evaluate(([w, h]) => {
          const s = document.querySelector('.lb-stage'), i = s.querySelector('img');
          i.style.width = w ? w + 'px' : ''; i.style.height = h ? h + 'px' : '';
          s.scrollTo(0, 0);
          const sr = s.getBoundingClientRect(), a = i.getBoundingClientRect();
          const L = a.left - sr.left, T = a.top - sr.top, R = s.clientWidth - (a.right - sr.left), Bt = s.clientHeight - (a.bottom - sr.top);
          s.scrollTo(s.scrollWidth, s.scrollHeight);
          const z = i.getBoundingClientRect();
          const endR = s.clientWidth - (z.right - sr.left), endB = s.clientHeight - (z.bottom - sr.top);
          const near = (x, y) => Math.abs(x - y) <= 1;
          const xOk = a.width < s.clientWidth ? L > 0 && near(L, R) : near(L, 0) && near(endR, 0);
          const yOk = a.height < s.clientHeight ? T > 0 && near(T, Bt) : near(T, 0) && near(endB, 0);
          i.style.width = ''; i.style.height = '';
          return xOk && yOk ? 'ok' : `${w}x${h}: L${L} R${R} T${T} B${Bt} endR${endR} endB${endB}`;
        }, [w, h]));
      }
      await P.locator('.lightbox img').click();
      out.push(await P.evaluate(() => {
        const box = document.querySelector('.lightbox'), s = box.querySelector('.lb-stage'), i = s.querySelector('img');
        const sr = s.getBoundingClientRect(), a = i.getBoundingClientRect();
        const L = a.left - sr.left, R = sr.right - a.right, T = a.top - sr.top, Bt = sr.bottom - a.bottom;
        return !box.classList.contains('zoomed') && Math.abs(L - R) <= 1 && Math.abs(T - Bt) <= 1 && getComputedStyle(s).display === 'grid' ? 'ok' : `unzoom: L${L} R${R} T${T} B${Bt}`;
      }));
      await P.keyboard.press('Escape');
      return out;
    };
    const lbPc = await lbPlace(V);
    const lbMc = await b.newContext({ viewport: { width: 390, height: 800 }, userAgent: UA });
    const lbM = await lbMc.newPage(); watch(lbM, 'visitor-mobile');
    const lbMo = await lbPlace(lbM);
    await lbMc.close();
    check('크게 보기 확대: 작은 사진은 가운데, 가로·세로·둘 다 큰 사진은 왼쪽·위부터 끝까지 스크롤, 다시 누르면 원래대로 (PC·휴대폰)',
      lbPc.every((x) => x === 'ok') && lbMo.every((x) => x === 'ok'), 'PC ' + lbPc.join(',') + ' | 폰 ' + lbMo.join(','));

    await A.goto(B + '/list?q=SPOILERSECRET7');
    const hidN = await A.locator('.post-list .post-item').count();
    await A.goto(B + '/list?q=' + encodeURIComponent('스포공개문장'));
    const pubTxt = await A.locator('.post-list').innerText().catch(() => '');
    check('스포일러: 가린 글자로는 검색 안 되고, 찾은 글 미리보기도 막대만', hidN === 0 && pubTxt.includes('■■■■■') && !pubTxt.includes('SPOILERSECRET7'), hidN + ' | ' + pubTxt.slice(0, 150));

    await A.goto(B + '/write?id=' + spId);
    await edReady();
    const inEd = await A.evaluate(() => {
      const e = tinymce.get('editor-area'), sp = e.getBody().querySelector('.spoiler');
      const color = e.getWin().getComputedStyle(sp).color;
      sp.classList.add('open'); sp.setAttribute('role', 'button'); sp.setAttribute('tabindex', '0');
      const out = e.getContent();
      e.setContent('<p><span class="spoiler open" role="button" tabindex="0" title="t">X</span></p>');
      return { color, out: out + e.getContent() };
    });
    check('스포일러: 편집기 안에서는 가리지 않고, 글 화면용 표시는 저장 안 함',
      inEd.color !== 'rgb(167, 170, 176)' && inEd.out.includes('<span class="spoiler">SPOILERSECRET7') && inEd.out.includes('<span class="spoiler">X</span>') && !/role=|tabindex|open|title=/.test(inEd.out), JSON.stringify(inEd).slice(0, 300));
    const edBg = () => A.evaluate(() => getComputedStyle(tinymce.get('editor-area').getBody()).backgroundColor);
    const bg0 = await edBg();
    await A.click('#theme-toggle'); await A.waitForTimeout(300);
    const bg1 = await edBg(), skin1 = await A.evaluate(() => !!document.querySelector('link[href*="/skins/ui/oxide-dark/"]'));
    await A.click('#theme-toggle'); await A.waitForTimeout(300);
    const bg2 = await edBg();
    check('글쓰기 화면에서 달 버튼 → 편집기 바탕·도구 모양도 바로 바뀜', bg0 !== bg1 && bg2 === bg0 && skin1, [bg0, bg1, bg2, skin1].join(' | '));
  }

  // ---------- 22-3. 이미지 묶음 (2열·3열·웹툰) ----------
  {
    const gc = await b.newContext({ storageState: await A.context().storageState(), userAgent: UA, viewport: { width: 1300, height: 900 } });
    const G = await gc.newPage(); watch(G, '묶음');
    const png = fs.readFileSync(FX('clean.png'));
    const P = (name) => ({ name, mimeType: 'image/png', buffer: png });
    const ready = () => G.waitForFunction(() => window.tinymce && tinymce.get('editor-area') && tinymce.get('editor-area').initialized, null, { timeout: 20000 });
    const btn = (k) => G.evaluate((k) => tinymce.get('editor-area').ui.registry.getAll().buttons[k].onAction(), k);
    const selectGroup = (i = 0) => G.evaluate((i) => { const ed = tinymce.get('editor-area'); ed.selection.select(ed.getBody().querySelectorAll('.img-group')[i]); }, i);
    const edit = async () => { await selectGroup(); await btn('imggroupedit'); await G.waitForSelector('.ig-dlg'); };
    const addFiles = async (names) => {
      const [fc] = await Promise.all([G.waitForEvent('filechooser'), G.click('.ig-drop:not([hidden]), .ig-more:not([hidden])')]);
      await fc.setFiles(names.map(P));
    };
    const names = () => G.$$eval('.ig-fn', (x) => x.map((e) => e.textContent).join(','));
    const content = () => G.evaluate(() => tinymce.get('editor-area').getContent());
    const parts = (html) => G.evaluate((html) => {
      const d = new DOMParser().parseFromString(html, 'text/html');
      return Array.from(d.querySelectorAll('.img-group')).map((g) => g.className + ':' + Array.from(g.children).map((c) => (c.nodeName === 'IMG' ? c.getAttribute('src') : c.nodeName)).join(','));
    }, html);
    const marks = /contenteditable|data-mce|data-ig/;
    const locked = () => G.evaluate(() => Array.from(tinymce.get('editor-area').getBody().querySelectorAll('.img-group')).every((g) => g.getAttribute('contenteditable') === 'false'));
    const waitGroup = (cls) => G.waitForFunction((cls) => tinymce.get('editor-area').getBody().querySelector('.img-group' + cls), cls || '', { timeout: 20000 });
    const reset = () => G.evaluate(() => { const ed = tinymce.get('editor-area'); ed.setContent(''); ed.setDirty(false); });

    // 넣기 창
    await G.goto(B + '/write?cat=' + DIARY); await ready();
    await btn('multiupload'); await G.waitForSelector('.ig-dlg');
    const empty = await G.evaluate(() => [!document.querySelector('.ig-drop').hidden, document.querySelector('.ig-list').hidden, document.querySelector('.ig-ok').disabled].join(','));
    await addFiles(['b.png', 'c.png', 'a.png']);
    const n1 = await names();
    await G.locator('.ig-row').nth(0).locator('[data-mv="1"]').click();
    const n2 = await names();
    await G.click('[data-layout="cols-3"]'); await G.click('.ig-ok');
    await waitGroup('.cols-3');
    const h1 = await content(), g1 = await parts(h1), src1 = g1[0].split(':')[1].split(',');
    check('이미지 묶음: 빈 창 → 이름순 → 순서 바꾸기 → 3열로 넣음 (편집 중에는 한 덩어리, 저장할 글에는 표시 없음)',
      empty === 'true,true,true' && n1 === 'a.png,b.png,c.png' && n2 === 'b.png,a.png,c.png' && g1.length === 1 && g1[0].startsWith('img-group cols-3:') && src1.length === 3 && !marks.test(h1) && await locked(),
      [empty, n1, n2, h1].join(' | '));
    // 창에 파일을 끌어다 놓기, 닫기(Esc)
    await btn('multiupload'); await G.waitForSelector('.ig-dlg');
    await G.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['x'], 'z.png', { type: 'image/png' })); dt.items.add(new File(['x'], 'memo.txt', { type: 'text/plain' }));
      document.querySelector('.ig-dlg').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    const dropped = await names();
    await G.keyboard.press('Escape');
    check('이미지 묶음: 창에 끌어다 놓은 파일은 이미지만 담고, Esc 로 닫으면 글은 그대로', dropped === 'z.png' && await G.locator('.ig-dlg').count() === 0 && await content() === h1, dropped);

    // 묶음을 눌러 나오는 도구로 편집·삭제
    await G.frameLocator('.tox-edit-area iframe').locator('.img-group img').first().click();
    await G.click('.tox-pop .tox-tbtn[aria-label="묶음 이미지 편집"]'); await G.waitForSelector('.ig-dlg');
    const opened = await G.evaluate(() => [document.querySelectorAll('.ig-row').length, document.querySelector('.ig-lay [aria-checked="true"]').getAttribute('data-layout'), document.querySelector('.ig-ok').textContent].join(','));
    await G.locator('.ig-row').nth(1).locator('[data-rm]').click();
    await G.click('[data-layout="cols-2"]'); await G.click('.ig-ok');
    await waitGroup('.cols-2');
    const h2 = await content(), g2 = await parts(h2);
    check('이미지 묶음: 묶음을 눌러 다시 열고 한 장 빼고 2열로 → 제자리에서 바뀜', opened === '3,cols-3,적용 (3장)' && g2.join() === `img-group cols-2:${src1[0]},${src1[2]}` && !marks.test(h2), opened + ' | ' + h2);
    // 실행 취소·다시 실행
    const step = async (k) => { await G.evaluate((k) => tinymce.get('editor-area').undoManager[k](), k); return [(await parts(await content())).join(), await locked(), marks.test(await content())].join(); };
    const back = await step('undo'), again = await step('redo');
    check('이미지 묶음: 실행 취소 한 번에 편집 전으로, 다시 실행하면 편집한 모양으로 (한 덩어리 유지)', back === [g1.join(), true, false].join() && again === [g2.join(), true, false].join(), back + ' | ' + again);
    // HTML 탭 왕복
    await G.click('.editor-tabs [data-mode="html"]');
    const src = await G.inputValue('#html-source');
    await G.click('.editor-tabs [data-mode="visual"]');
    check('이미지 묶음: HTML 탭에 다녀와도 그대로', src === h2 && await content() === h2 && await locked(), src);
    // 웹툰 묶음도 넣고 저장 → 글 화면·다시 열기
    await G.evaluate(() => { const ed = tinymce.get('editor-area'); ed.selection.select(ed.getBody(), true); ed.selection.collapse(false); });
    await btn('multiupload'); await G.waitForSelector('.ig-dlg'); await addFiles(['w1.png', 'w2.png']);
    await G.click('[data-layout="webtoon"]'); await G.click('.ig-ok'); await waitGroup('.webtoon');
    await G.fill('input[name=title]', '이미지 묶음 시험');
    await Promise.all([G.waitForNavigation(), G.click('.write-bar button[type=submit]')]);
    const gid = Number(new URL(G.url()).searchParams.get('id'));
    const saved = () => JSON.parse(d1(`SELECT content FROM posts WHERE id = ${gid}`))[0].results[0].content;
    const s1 = saved(), sp = await parts(s1), used = sp.flatMap((x) => x.split(':')[1].split(','));
    await G.goto(B + '/write?id=' + gid); await ready();
    const reopened = await locked();
    await Promise.all([G.waitForNavigation(), G.click('.write-bar button[type=submit]')]);
    check('이미지 묶음: 저장한 글에 편집기 표시가 없고, 다시 열어 그대로 저장해도 같음', sp.length === 2 && sp[1].startsWith('img-group webtoon:') && used.length === 4 && !marks.test(s1) && reopened && saved() === s1, s1);

    // 방문자: 묶음 안 사진이 보이고, 눌러서 크게 보면 묶음 사진끼리 넘어감
    await V.goto(B + '/post?id=' + gid);
    const seen = await Promise.all(used.map(async (u) => (await V.request.get(B + u)).status()));
    await V.locator('.entry .img-group img').first().click();
    const lb1 = await text(V, '.lightbox.open .lb-count');
    await V.keyboard.press('ArrowRight');
    const lb2 = await text(V, '.lightbox.open .lb-count');
    await V.keyboard.press('Escape');
    check('이미지 묶음: 방문자에게 사진이 모두 보이고 크게 보기에서 넘어감', seen.every((x) => x === 200) && lb1 === '1 / 4' && lb2 === '2 / 4', [seen, lb1, lb2].join(' | '));
    // 배치: PC 3열·폰 2열, 웹툰은 틈 없음
    const lay = async (html, w) => {
      await V.setViewportSize({ width: w, height: 900 });
      return V.evaluate((html) => {
        const e = document.querySelector('.entry'); e.innerHTML = html;
        return Array.from(e.querySelectorAll('.img-group')).map((g) => {
          const r = Array.from(g.children).map((c) => c.getBoundingClientRect());
          return new Set(r.map((x) => Math.round(x.left))).size + (g.classList.contains('webtoon') ? '/' + Math.round(r[1].top - r[0].bottom) : '');
        }).join();
      }, html);
    };
    const I = '<img src="/uploads/none.png" alt="" style="height:40px">', L = ['cols-2', 'cols-3', 'webtoon'].map((k) => `<div class="img-group ${k}">${I.repeat(3)}</div>`).join('');
    const pc = await lay(L, 1300), ph = await lay(L, 390);
    await V.setViewportSize({ width: 1300, height: 900 });
    check('이미지 묶음: PC 는 2열·3열, 휴대폰은 3열도 2열, 웹툰은 사이 틈 없음', pc === '2,3,1/0' && ph === '2,2,1/0', pc + ' | ' + ph);
    const inUse = d1(`SELECT key FROM post_images WHERE post_id = ${gid}`);
    check('이미지 묶음: 저장하면 묶음 안 사진이 모두 사용 중으로 기록됨 (사진 정리 대상이 아님)', used.every((u) => inUse.includes('"' + u.replace('/uploads/', '') + '"')), used.join());

    // 첫 페이지에 넣은 묶음
    const homeBefore = d1("SELECT v FROM settings WHERE k = 'home_html'");
    await G.goto(B + '/home/edit'); await ready();
    await G.evaluate((h) => { const ed = tinymce.get('editor-area'); ed.setContent(h + '<p>첫 페이지</p>'); }, s1);
    const homeLocked = await locked();
    await Promise.all([G.waitForNavigation(), G.click('.write-bar button[type=submit]')]);
    await V.goto(B + '/');
    check('이미지 묶음: 첫 페이지에도 들어감', homeLocked && JSON.stringify(await V.$$eval('.home-page .img-group', (g) => g.map((x) => x.className + ':' + x.querySelectorAll('img').length))) === '["img-group cols-2:2","img-group webtoon:2"]' && !marks.test(d1("SELECT v FROM settings WHERE k = 'home_html'")));
    const hv = JSON.parse(homeBefore)[0].results[0]?.v || '';
    d1(`UPDATE settings SET v = '${hv.replace(/'/g, "''")}' WHERE k = 'home_html'`);

    // 임시 저장본을 되살려도 묶음 그대로, 저장할 글에 표시 없음
    await G.goto(B + '/write?cat=' + DIARY); await ready();
    await G.evaluate((h) => { const ed = tinymce.get('editor-area'); ed.setContent(h); ed.setDirty(true); ed.plugins.autosave.storeDraft(); ed.setDirty(false); }, s1);
    await G.reload(); await ready();
    await G.waitForFunction(() => tinymce.get('editor-area').getBody().querySelector('.img-group'), null, { timeout: 5000 }).catch(() => {});
    const dr = await content();
    check('이미지 묶음: 임시 저장글을 불러와도 그대로', (await parts(dr)).join() === sp.join() && !marks.test(dr) && await locked(), dr);
    // 「기본」을 고르면 묶음이 풀림, 휴지통은 묶음만 지움
    await edit(); await G.click('[data-layout=""]'); await G.click('.ig-ok'); await G.waitForSelector('.ig-dlg', { state: 'detached' });
    const h3 = await content(), solo = src1[0] && h3.includes(`<p><img src="${src1[0]}"`) && h3.includes(`<p><img src="${src1[2]}"`);
    await selectGroup(); await btn('imggroupremove');
    const h4 = await content();
    check('이미지 묶음: 「기본」으로 바꾸면 한 장씩 풀리고, 삭제는 묶음만 지움', solo && (await parts(h3)).join() === sp[1] && (await parts(h4)).length === 0 && h4.includes(src1[0]) && h4.includes(src1[2]), h3 + ' | ' + h4);
    // 「기본」으로 넣은 글은 예전과 같은 HTML
    await G.evaluate(() => { const ed = tinymce.get('editor-area'); ed.setContent('<p>가나다라</p>'); ed.selection.setCursorLocation(ed.getBody().firstChild.firstChild, 2); });
    await btn('multiupload'); await G.waitForSelector('.ig-dlg'); await addFiles(['2.png', '10.png']); await G.click('.ig-ok');
    await G.waitForFunction(() => tinymce.get('editor-area').getBody().querySelectorAll('img').length === 2);
    const plain = (await content()).replace(/src="[^"]+"/g, 'src').replace(/ (width|height)="\d+"/g, '').replace(/\n/g, '');
    check('이미지 여러 장: 「기본」은 예전처럼 한 장씩 문단으로 들어감', plain === '<p>가나</p><p><img src alt=""></p><p><img src alt=""></p><p>다라</p>', plain);
    await reset();

    // 다른 조작과 겹치는 경우
    const U = (n) => `/uploads/2026/01/${n}.png`;
    const G2 = `<div class="img-group cols-2"><img src="${U('ga')}" alt=""><img src="${U('gb')}" alt=""></div>`;
    // 앞 시험이 띄운 알림이 남아 도구 버튼을 가리지 않게 모두 닫고, 화면에서 사라질 때까지 기다림 (notificationManager.close() 는 한 번에 하나만 닫음)
    const closeNotes = async () => {
      await G.evaluate(() => { const m = tinymce.get('editor-area').notificationManager; while (m.getNotifications().length) m.close(); });
      await G.waitForFunction(() => !document.querySelector('.tox-notification'));
    };
    const set = async (html) => { await closeNotes(); await G.evaluate((h) => { const ed = tinymce.get('editor-area'); ed.setContent(h); ed.selection.setCursorLocation(ed.getBody().lastChild, 0); }, html); };
    const notes = () => G.$$eval('.tox-notification', (l) => l.map((n) => n.textContent).join(' / '));
    let release;
    const hold = async () => { const gate = new Promise((res) => { release = res; }); await G.route('**/upload', async (rt) => { await gate; await rt.continue(); }); };
    const finish = async () => { release(); await G.waitForFunction(() => !document.querySelector('.tox-notification--info'), null, { timeout: 20000 }); await G.waitForTimeout(100); await G.unroute('**/upload'); };
    const apply = async () => { await G.click('.ig-ok'); await G.waitForSelector('.tox-notification--info'); };

    await set(G2 + '<p>뒤</p>'); await hold(); await edit(); await addFiles(['t1.png']); await apply();
    await G.evaluate(() => { const ed = tinymce.get('editor-area'); ed.dom.remove(ed.getBody().querySelector('.img-group')); });
    await finish();
    const r1 = await content(), m1 = await notes();
    check('이미지 묶음 (반례 1): 올리는 동안 지운 묶음은 다시 생기지 않고 알림', !r1.includes('img-group') && m1.includes('수정되거나 삭제되어 실패했습니다') && !m1.includes('업로드 완료'), r1 + ' | ' + m1);

    await set(G2 + '<p>뒤</p>'); await hold(); await edit(); await addFiles(['t2.png']); await apply();
    await G.evaluate(() => { const g = tinymce.get('editor-area').getBody().querySelector('.img-group'); g.classList.replace('cols-2', 'cols-3'); });
    await finish();
    const r1b = await parts(await content());
    check('이미지 묶음 (반례 1-2): 올리는 동안 바뀐 묶음은 바뀐 그대로 둠', r1b.join() === `img-group cols-3:${U('ga')},${U('gb')}` && (await notes()).includes('수정되거나 삭제되어 실패했습니다'), r1b.join());

    // 새로 넣는 사진은 올리는 동안 골라 둔 글을 지우지 않고 그 뒤에 들어감
    const pickText = (how) => G.evaluate((how) => {
      const ed = tinymce.get('editor-area'); ed.focus();
      if (how === 'all') { ed.execCommand('SelectAll'); return; }
      if (how === 'group') { ed.selection.select(ed.getBody().querySelector('.img-group')); return; }
      const t = ed.getBody().querySelectorAll('p')[1].firstChild, r = ed.dom.createRng();
      r.setStart(t, 0); r.setEnd(t, t.data.indexOf('.') + 1); ed.selection.setRng(r);
    }, how);
    for (const [how, layout, name] of [['text', '', '문장·기본'], ['text', 'cols-2', '문장·2열'], ['all', '', '글 전체·기본'], ['all', 'cols-2', '글 전체·2열'], ['group', 'cols-2', '다른 묶음·2열']]) {
      const base = (how === 'group' ? G2 : '') + '<p>첫째 줄.</p><p>고른 문장. 남은 문장.</p><p>셋째 줄.</p>';
      await set(base); await G.evaluate(() => { const ed = tinymce.get('editor-area'); ed.undoManager.clear(); ed.undoManager.add(); });
      const before = await content();
      await hold(); await btn('multiupload'); await G.waitForSelector('.ig-dlg'); await addFiles(['s1.png', 's2.png']); await G.click(`[data-layout="${layout}"]`); await apply();
      await pickText(how);
      const picked = await G.evaluate(() => tinymce.get('editor-area').selection.isCollapsed());
      await finish();
      const got = await content();
      const seq = await G.evaluate((html) => { // 글과 사진이 놓인 차례
        const d = new DOMParser().parseFromString(html, 'text/html'), w = d.createTreeWalker(d.body, 5), out = [];
        while (w.nextNode()) { const n = w.currentNode; if (n.nodeName === 'IMG') out.push(/\/g[ab]\.png/.test(n.getAttribute('src')) ? '옛' : '새'); else if (n.nodeType === 3 && n.data.trim()) out.push(n.data.trim()); }
        return out.join('|');
      }, got);
      const want = how === 'text' ? '첫째 줄.|고른 문장.|새|새|남은 문장.|셋째 줄.' : how === 'all' ? '첫째 줄.|고른 문장. 남은 문장.|셋째 줄.|새|새' : '옛|옛|새|새|첫째 줄.|고른 문장. 남은 문장.|셋째 줄.';
      await G.evaluate(() => tinymce.get('editor-area').undoManager.undo());
      const undone = await content();
      check(`이미지 여러 장 넣기: 올리는 동안 고른 글이 남고 사진은 그 뒤에 들어감, 실행 취소도 됨 (${name})`, !picked && seq === want && undone === before, `${seq} | 취소 뒤 ${undone === before} ${undone === before ? '' : undone}`);
    }

    await set('<p>앞</p>'); await hold(); await btn('multiupload'); await G.waitForSelector('.ig-dlg'); await addFiles(['t3.png', 't4.png']); await G.click('[data-layout="cols-2"]'); await apply();
    await G.click('.editor-tabs [data-mode="html"]');
    const stay = await G.evaluate(() => document.getElementById('html-source').hidden), m2 = await notes();
    let asked = '';
    G.once('dialog', (d) => { asked = d.message(); d.dismiss(); });
    await G.fill('input[name=title]', '올리는 중 등록 시험');
    await G.evaluate(() => document.getElementById('write-form').requestSubmit());
    await G.waitForTimeout(200);
    const stayed = new URL(G.url()).pathname === '/write';
    await finish();
    const r2 = await parts(await content());
    check('이미지 묶음 (반례 2): 올리는 동안 HTML 탭 전환과 등록을 막고, 끝나면 묶음이 글에 들어감',
      stay && m2.includes('업로드를 마친 뒤 HTML 탭으로') && asked.includes('업로드가 끝난 뒤 등록') && stayed && r2.length === 1 && r2[0].split(',').length === 2, [stay, m2, asked, stayed, r2].join(' | '));

    await set(G2 + '<p id="keep-me">다음</p>'); await edit(); await G.click('[data-layout="cols-3"]'); await G.click('.ig-ok'); await waitGroup('.cols-3');
    check('이미지 묶음 (반례 3): 배치만 바꿔도 다음 문단의 id 가 남음', (await content()).includes('<p id="keep-me">다음</p>'), await content());

    await set(G2.replace(/(<img[^>]*gb[^>]*>)/, '<a href="/x">$1</a><p>설명</p>') + '<p>뒤</p>');
    const b4 = await content(); await selectGroup(); await btn('imggroupedit'); await G.waitForTimeout(200);
    check('이미지 묶음 (반례 4): 링크·글이 든 묶음은 편집 창을 열지 않고 알림', await G.locator('.ig-dlg').count() === 0 && await content() === b4 && (await notes()).includes('편집할 수 없습니다'), b4);

    await set('<details class="mce-accordion" open="open"><summary>접기</summary>' + G2 + '</details><p>끝</p>');
    await edit(); await G.click('[data-layout="cols-3"]'); await G.click('.ig-ok'); await waitGroup('.cols-3');
    const r5 = await G.evaluate(() => { const ed = tinymce.get('editor-area'); return [ed.getBody().lastElementChild.textContent, !!ed.selection.getNode().closest('details')].join(); });
    check('이미지 묶음 (반례 5): 접기 안 마지막 묶음을 고쳐도 커서와 빈 줄이 접기 안에 있음', r5 === '끝,true', r5);

    await set(G2.replace('ga.png', 'bad%E0%A4%A.png') + '<p>뒤</p>'); await edit();
    const r6 = await names(); await G.click('.ig-cancel');
    check('이미지 묶음 (반례 6): 파일 이름의 % 표기가 잘못돼도 편집 창이 열림', r6 === 'bad%E0%A4%A.png,gb.png', r6);

    await set(G2 + '<p>뒤</p>'); await edit();
    const inDlg = () => G.evaluate(() => !!document.activeElement.closest('.ig-dlg'));
    await G.focus('.ig-ok'); await G.keyboard.press('Tab'); const t1 = await inDlg();
    await G.keyboard.press('Shift+Tab'); const t2 = await inDlg();
    await G.focus('[data-layout="cols-2"]'); await G.keyboard.press('ArrowRight');
    const arrow = await G.evaluate(() => document.querySelector('.ig-lay [aria-checked="true"]').getAttribute('data-layout') + document.activeElement.getAttribute('data-layout'));
    const lbl = await G.getAttribute('.ig-row:nth-child(2) [data-rm]', 'aria-label');
    await G.click('.ig-cancel');
    check('이미지 묶음 (반례 7): Tab 은 창 안에서 돌고, 배치는 방향키로, 버튼 이름에 번호', t1 && t2 && arrow === 'cols-3cols-3' && lbl === '2번 빼기', [t1, t2, arrow, lbl].join());

    await set(G2.replace('</div>', `<img src="${U('gc')}" alt=""></div>`) + '<p>뒤</p>'); await edit();
    const drag = async (sel) => {
      const s = await G.locator('.ig-row').nth(2).locator(sel).boundingBox(), t = await G.locator('.ig-row').nth(0).boundingBox();
      await G.mouse.move(s.x + s.width / 2, s.y + s.height / 2); await G.mouse.down(); await G.mouse.move(s.x + s.width / 2, t.y + 3, { steps: 10 }); await G.mouse.up();
      return names();
    };
    const d1n = await drag('.ig-fn'), d2n = await drag('.ig-grip');
    const ta = await G.evaluate(() => ['.ig-row', '.ig-grip'].map((x) => getComputedStyle(document.querySelector(x)).touchAction).join());
    await G.click('.ig-cancel');
    check('이미지 묶음 (반례 8): 손잡이로만 순서를 바꾸고, 줄의 나머지는 스크롤', d1n === 'ga.png,gb.png,gc.png' && d2n === 'gc.png,ga.png,gb.png' && ta === 'auto,none', [d1n, d2n, ta].join(' | '));

    await set(G2 + '<p>뒤</p>');
    await G.route('**/upload', (rt) => rt.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: '시험용 실패' }) }));
    await edit(); await G.locator('.ig-row').nth(0).locator('[data-rm]').click(); await addFiles(['t5.png']); await G.click('.ig-ok');
    await G.waitForSelector('.tox-notification--warning');
    const r9 = await parts(await content()), m9 = await notes();
    await G.unroute('**/upload');
    check('이미지 묶음 (반례 9): 하나라도 올리지 못하면 원래 묶음 그대로', r9.join() === `img-group cols-2:${U('ga')},${U('gb')}` && m9.includes('수정하지 못했습니다') && m9.includes('실패 1장'), r9.join() + ' | ' + m9);

    // 묶음을 실제로 누르고 도구 버튼도 실제로 누른 뒤 바로 키를 침 (버튼 동작만 부르면 선택 상태가 달라 못 잡음)
    await gc.route('**/uploads/2026/01/g*.png', (rt) => rt.fulfill({ contentType: 'image/png', body: png }));
    const wrap = { 사이: `<p>앞글</p>${G2}<p>뒷글</p>`, 맨앞: `${G2}<p>뒷글</p>`, 맨끝: `<p>앞글</p>${G2}`, 묶음만: G2,
      접기: `<p>앞글</p><details class="mce-accordion" open="open"><summary>제목</summary>${G2}</details><p>뒷글</p>`,
      표: `<p>앞글</p><table><tbody><tr><td>${G2}</td><td>칸</td></tr></tbody></table><p>뒷글</p>` };
    const GF = G.frameLocator('.tox-edit-area iframe');
    const state = () => G.evaluate(() => { const ed = tinymce.get('editor-area'), y = ed.getBody(); return y ? { text: y.textContent, html: ed.getContent() } : null; });
    const afterTool = async (html, key, tool) => {
      if (!(await state())) { G.once('dialog', (d) => d.accept()); await G.goto(B + '/write?cat=' + DIARY); await ready(); }
      await closeNotes();
      await G.evaluate((h) => { const ed = tinymce.get('editor-area'); ed.setContent(h); ed.undoManager.clear(); ed.undoManager.add(); }, html);
      await GF.locator('.img-group img').first().click();
      await tool();
      if (key === '가') await G.keyboard.insertText('가'); else await G.keyboard.press(key);
      const s = await state();
      if (!s) return '편집기 본문이 없어짐';
      // Backspace·Delete 는 옆 글자 하나까지 지울 수 있음
      const lost = ['앞글', '뒷글', '제목', '칸'].filter((x) => html.includes(x) && !s.text.includes(x) && !(/^(Backspace|Delete)$/.test(key) && [...x].some((c) => s.text.includes(c))));
      if (lost.length) return '없어진 글: ' + lost.join();
      if (key === '가' && !s.html.includes('가')) return '친 글자가 안 들어감';
      for (let i = 0; i < 3; i++) { await G.evaluate(() => tinymce.get('editor-area').undoManager.undo()); if ((await content()).includes('img-group cols-2')) return ''; }
      return '실행 취소로 묶음이 안 돌아옴';
    };
    const KEYS = ['Backspace', 'Enter', 'Delete', '가'];
    const sweep = async (places, tool) => {
      const bad = [];
      for (const w of places) for (const k of KEYS) { const r = await afterTool(wrap[w], k, tool); if (r) bad.push(`${w}·${k}: ${r}`); }
      return bad;
    };
    const trash = await sweep(Object.keys(wrap), () => G.click('.tox-pop .tox-tbtn[aria-label="묶음 이미지 삭제"]'));
    check('이미지 묶음: 휴지통으로 지운 직후 키를 눌러도 글이 남고, 실행 취소로 묶음이 돌아옴', !trash.length, trash.join(' | '));
    const redo = (layout) => async () => {
      await G.click('.tox-pop .tox-tbtn[aria-label="묶음 이미지 편집"]'); await G.click(`[data-layout="${layout}"]`); await G.click('.ig-ok');
      await G.waitForFunction(() => !tinymce.get('editor-area').getBody().querySelector('.img-group.cols-2'));
    };
    const swap = [...await sweep(['사이', '묶음만', '접기'], redo('cols-3')), ...await sweep(['사이', '묶음만', '접기'], redo(''))];
    check('이미지 묶음: 다시 편집하거나 「기본」으로 푼 직후 키를 눌러도 글이 남고, 실행 취소로 돌아옴', !swap.length, swap.join(' | '));

    // 휴대폰 폭 + 긴 파일 이름: 창과 버튼이 화면 안에
    const longName = 'Screenshot_20261223_071512_com.example.reallylonggamename.png';
    const outside = () => G.evaluate(() => ['.ig-dlg', '.ig-ok', '[data-layout="webtoon"]', '.ig-row [data-rm]'].filter((q) => { const r = document.querySelector(q).getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; }).join());
    const over = [];
    for (const width of [390, 360]) {
      await G.setViewportSize({ width, height: 800 });
      await set('<p>글</p>'); await btn('multiupload'); await G.waitForSelector('.ig-dlg'); await addFiles([longName, 'a.png']);
      over.push(await outside()); await G.keyboard.press('Escape');
      await set(G2.replace('ga.png', longName) + '<p>뒤</p>'); await edit();
      over.push(await outside()); await G.keyboard.press('Escape');
    }
    await G.setViewportSize({ width: 1300, height: 900 });
    check('이미지 묶음: 파일 이름이 길어도 휴대폰에서 창과 버튼이 화면 안에 있음 (새로 넣기·다시 편집)', over.every((x) => !x), over.join(' / '));

    await reset(); await gc.close();
    d1(`DELETE FROM posts WHERE id = ${gid}; DELETE FROM post_images WHERE post_id = ${gid}`);
  }

  // ---------- 22-4. 이미지 묶음: 비율대로 폭 나누기 ----------
  {
    const gc = await b.newContext({ storageState: await A.context().storageState(), userAgent: UA, viewport: { width: 1300, height: 900 } });
    const G = await gc.newPage(); watch(G, '이미지 묶음 비율 편집기');
    const chk = (ok, name, detail) => check(name, ok, detail);
    const rows = (q) => JSON.parse(d1(q))[0].results;
    const pic = (w, h, size = true) => `<img src="/uploads/2026/01/r-${w}x${h}.png"${size ? ` width="${w}" height="${h}"` : ''} alt="">`;
    const fake = (ctx) => ctx.route('**/uploads/2026/01/r-*', (rt) => {
      const [, w, h] = /r-(\d+)x(\d+)/.exec(rt.request().url());
      return rt.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="teal"/></svg>` });
    });
    const L = pic(1500, 1000), T = pic(1000, 1500), S = pic(1000, 1000), X = pic(300, 2000), N = pic(1500, 1000, false), M = pic(260, 180);
    const grp = (cols, ...p) => `<div class="img-group cols-${cols}">${p.join('')}</div>`;
    const LIST = [grp(2, L, T), grp(2, T, L, L), grp(2, L, S, M), grp(3, L, T, S), grp(3, T, L, S, T), grp(3, S, T, L, L, T), grp(2, L, X), grp(2, N, T),
      grp(2, L, T, N), `<div class="img-group webtoon">${L}${L}</div>`, grp(2, L, `<a href="/x">${T}</a>`)];
    const BODY = LIST.join('\n') + '<p>끝</p>';
    const put = (title, body) => { d1(`INSERT INTO posts (category, title, content, excerpt, created_at, updated_at) VALUES ('${DIARY}', '${title}', '${body.replace(/'/g, "''")}', '', '2024-01-01 00:00:00', '2024-01-01 00:00:00')`); return rows('SELECT MAX(id) AS id FROM posts')[0].id; };
    const saved = (id) => rows(`SELECT content FROM posts WHERE id = ${id}`)[0].content;
    const id = put('이미지 묶음 비율', BODY);
    // 묶음마다 줄(위치 y 가 같은 사진)별로 [왼쪽, 폭, 높이] 와 묶음 폭
    const measure = (root) => Array.from(root.querySelectorAll('.img-group')).map((g) => {
      const o = g.getBoundingClientRect(), by = {};
      g.querySelectorAll('img').forEach((m) => { const c = m.getBoundingClientRect(); (by[Math.round(c.top - o.top)] ||= []).push([c.left - o.left, c.width, c.height]); });
      return { W: o.width, rows: Object.keys(by).sort((x, y) => x - y).map((k) => by[k]) };
    });
    const near = (x, y, d = 0.6) => Math.abs(x - y) <= d;
    const full = (g, i, n) => { // 한 줄이 높이가 같고 폭을 꽉 채움
      const q = g.rows[i];
      return !!q && q.length === n && q.every((c) => near(c[2], q[0][2])) && near(q.reduce((s, c) => s + c[1], 0) + 6 * (n - 1), g.W);
    };
    const ratio = (g, i, k, v) => near(g.rows[i][k][1] / g.rows[i][k][2], v, 0.02); // 찌그러지지 않음
    const one = (g, i, w, h) => { // 남은 한 장: 본문 폭 안에서 원래 크기, 가운데
      const q = g.rows[i], ew = Math.min(w, g.W);
      return !!q && q.length === 1 && near(q[0][1], ew) && near(q[0][2], ew * h / w) && near(q[0][0], (g.W - ew) / 2);
    };
    const same = (g, i, n) => g.rows[i].length === n && g.rows[i].every((c) => near(c[1], (g.W - 6) / 2)); // 지금까지의 똑같은 폭
    const common = (m) => ({
      '2열 2장': m[0].rows.length === 1 && full(m[0], 0, 2) && ratio(m[0], 0, 0, 1.5) && ratio(m[0], 0, 1, 2 / 3),
      '2열 3장': m[1].rows.length === 2 && full(m[1], 0, 2) && one(m[1], 1, 1500, 1000),
      '작은 사진': full(m[2], 0, 2) && one(m[2], 1, 260, 180),
      '너무 좁은 줄': same(m[6], 0, 2),
      '크기 정보 없음': same(m[7], 0, 2),
      '크기 없는 한 장': full(m[8], 0, 2) && near(m[8].rows[1][0][1], (m[8].W - 6) / 2) && near(m[8].rows[1][0][0], 0),
      '웹툰': m[9].rows.length === 2 && near(m[9].rows[0][0][1], Math.min(560, m[9].W)),
      '링크 든 묶음': near(m[10].rows[0][0][1], (m[10].W - 6) / 2),
    });
    const pcCheck = (m) => ({ ...common(m),
      '3열 3장': m[3].rows.length === 1 && full(m[3], 0, 3) && ratio(m[3], 0, 1, 2 / 3),
      '3열 4장': m[4].rows.length === 2 && full(m[4], 0, 3) && one(m[4], 1, 1000, 1500),
      '3열 5장': m[5].rows.length === 2 && full(m[5], 0, 3) && full(m[5], 1, 2) });
    const phoneCheck = (m) => ({ ...common(m),
      '3열 3장': m[3].rows.length === 2 && full(m[3], 0, 2) && one(m[3], 1, 1000, 1000),
      '3열 4장': m[4].rows.length === 2 && full(m[4], 0, 2) && full(m[4], 1, 2),
      '3열 5장': m[5].rows.length === 3 && full(m[5], 0, 2) && full(m[5], 1, 2) && one(m[5], 2, 1000, 1500) });
    const bad = (o) => Object.keys(o).filter((k) => !o[k]).join(', ');
    const loadAll = (p) => p.evaluate(() => Promise.all(Array.from(document.images).map((m) => { m.loading = 'eager'; return m.decode().catch(() => {}); })));
    const views = {};
    for (const [name, width, check] of [['PC', 1280, pcCheck], ['휴대폰', 390, phoneCheck]]) {
      const ctx = await b.newContext({ viewport: { width, height: 900 }, userAgent: UA });
      await fake(ctx);
      const p = await ctx.newPage(); watch(p, '이미지 묶음 비율 ' + name);
      await p.goto(B + '/post?id=' + id);
      await loadAll(p);
      const m = await p.evaluate(`(${measure})(document.querySelector('.entry'))`);
      views[name] = m;
      chk(m.length === 11 && !bad(check(m)), `이미지 묶음 비율(${name}): 한 줄은 높이가 같고 폭을 꽉 채움, 남은 한 장은 한 장 첨부 크기로 가운데, 좁은 줄·크기 없는 사진·웹툰은 그대로`, bad(check(m)));
      if (name === 'PC') {
        await p.locator('.img-group img').nth(1).click();
        chk(await p.locator('.lightbox.open .lb-count').textContent() === '2 / 30', '이미지 묶음 비율: 눌러서 크게 보기는 그대로', await p.locator('.lightbox .lb-count').textContent());
      }
      await ctx.close();
    }
    chk(saved(id) === BODY, '이미지 묶음 비율: 글을 봐도 저장된 본문은 그대로');

    // 첫 페이지에 넣은 묶음도 같은 규칙
    {
      const old = rows("SELECT v FROM settings WHERE k = 'home_html'")[0]?.v ?? '';
      d1(`INSERT OR REPLACE INTO settings (k, v) VALUES ('home_html', '${BODY.replace(/'/g, "''")}')`);
      const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, userAgent: UA });
      await fake(ctx);
      const p = await ctx.newPage(); watch(p, '이미지 묶음 비율 첫 페이지');
      await p.goto(B + '/'); await loadAll(p);
      const m = await p.evaluate(`(${measure})(document.querySelector('.home-page .entry'))`);
      chk(m.length === 11 && !bad(pcCheck(m)), '이미지 묶음 비율: 첫 페이지에서도 같은 규칙', bad(pcCheck(m)));
      await ctx.close();
      d1(`UPDATE settings SET v = '${old.replace(/'/g, "''")}' WHERE k = 'home_html'`);
    }

    // 편집기: 같은 모양으로 보이고, 계산값은 저장본·실행 취소·임시저장에 남지 않음
    await fake(gc);
    await G.goto(B + '/write?id=' + id);
    await G.waitForFunction(() => window.tinymce && tinymce.activeEditor && tinymce.activeEditor.initialized && tinymce.activeEditor.getBody().querySelector('.img-group[data-fit]'), null, { timeout: 20000 });
    const em = await G.evaluate(`(${measure})(tinymce.activeEditor.getBody())`);
    const st = await G.evaluate(() => { const ed = tinymce.activeEditor; return { dirty: ed.isDirty(), undo: ed.undoManager.hasUndo(), raw: ed.getContent({ format: 'raw' }), html: ed.getContent() }; });
    chk(em.length === 11 && !bad(pcCheck(em)), '이미지 묶음 비율(편집기): 글 화면과 같은 규칙으로 보임', bad(pcCheck(em)));
    chk(!st.dirty && !st.undo && !/data-fit|--w/.test(st.raw + st.html), '이미지 묶음 비율(편집기): 열기만 하면 고친 글로 치지 않고, 꺼낸 본문에 계산값 없음', JSON.stringify({ dirty: st.dirty, undo: st.undo }));
    const edit = async (i, act) => {
      await G.evaluate((i) => { const ed = tinymce.activeEditor; ed.selection.select(ed.getBody().querySelectorAll('.img-group')[i]); ed.ui.registry.getAll().buttons.imggroupedit.onAction(); }, i);
      await G.waitForSelector('.ig-dlg');
      await act();
      await G.click('.ig-ok');
      await G.waitForSelector('.ig-dlg', { state: 'detached' });
    };
    await edit(3, () => G.click('[data-layout="cols-2"]')); // 3열 3장 → 2열
    await G.waitForFunction(() => tinymce.activeEditor.getBody().querySelectorAll('.img-group')[3].classList.contains('cols-2'));
    const e2 = (await G.evaluate(`(${measure})(tinymce.activeEditor.getBody())`))[3];
    await G.evaluate(() => tinymce.activeEditor.undoManager.undo());
    const e3 = (await G.evaluate(`(${measure})(tinymce.activeEditor.getBody())`))[3];
    chk(e2.rows.length === 2 && full(e2, 0, 2) && one(e2, 1, 1000, 1000) && e3.rows.length === 1 && full(e3, 0, 3), '이미지 묶음 비율(편집기): 배치를 바꾸면 바로 다시 나누고, 실행 취소하면 돌아옴', JSON.stringify([e2, e3]));
    await edit(3, () => G.click('[data-layout="cols-2"]'));
    await edit(0, () => G.click('[data-layout=""]')); // 묶음 풀기
    await Promise.all([G.waitForNavigation(), G.evaluate(() => document.querySelector('#editor-area').closest('form').requestSubmit())]);
    const after = saved(id);
    chk(!/data-fit|--p?[wm]:|contenteditable|data-mce|style=/.test(after) && after.includes('<div class="img-group cols-2">') && !after.includes(LIST[0]) && (after.match(/<img /g) || []).length === 31,
      '이미지 묶음 비율(편집기): 묶음을 다시 편집해 저장해도 계산값이 글에 남지 않음', after.slice(0, 300));
    await G.goto(B + '/write');
    await G.waitForFunction(() => window.tinymce && tinymce.activeEditor && tinymce.activeEditor.initialized, null, { timeout: 20000 });
    // iframe 이 든 글은 실행 취소·다시 실행 때 SetContent 가 오지 않음
    await G.evaluate((g) => {
      const ed = tinymce.activeEditor;
      ed.setContent('<p>앞</p>' + g + '<p><iframe src="about:blank"></iframe></p>');
      ed.undoManager.clear(); ed.undoManager.add();
      ed.undoManager.transact(() => { ed.getBody().querySelector('p').textContent = '고침'; });
    }, grp(2, L, T));
    const im = [];
    for (const k of ['undo', 'redo']) {
      const text = await G.evaluate((k) => { const ed = tinymce.activeEditor; ed.undoManager[k](); return ed.getBody().querySelector('p').textContent; }, k);
      im.push({ text, g: (await G.evaluate(`(${measure})(tinymce.activeEditor.getBody())`))[0] });
    }
    const clean = await G.evaluate(() => !/data-fit/.test(tinymce.activeEditor.getContent() + tinymce.activeEditor.getContent({ format: 'raw' })));
    chk(im[0].text === '앞' && im[1].text === '고침' && im.every((x) => full(x.g, 0, 2) && ratio(x.g, 0, 1, 2 / 3)) && clean, '이미지 묶음 비율(편집기): iframe 이 든 글에서 실행 취소·다시 실행해도 새 모양 그대로', JSON.stringify(im));
    await G.evaluate(() => { tinymce.activeEditor.setContent(''); tinymce.activeEditor.setDirty(false); });
    d1(`DELETE FROM posts WHERE id = ${id}; DELETE FROM post_images WHERE post_id = ${id}`);
    await gc.close();
  }

  // ---------- 22-5. 방문자 새 글 알림 ----------
  {
    const ok = (cond, name, detail) => check(name, cond, detail);
    const rows = (q) => JSON.parse(d1(q))[0].results;
    const wide = { viewport: { width: 1300, height: 900 }, userAgent: UA };
    const adctx = await b.newContext({ ...wide, storageState: await A.context().storageState() });
    const nctx = await b.newContext(wide);
    const made = []; let catsOrig = null;
    try {
    const ad = await adctx.newPage(); watch(ad, '새 글 알림 관리자');
    await ad.goto(B + '/settings');
    const adCsrf = await ad.getAttribute('input[name=csrf]', 'value');
    const write = async (form) => {
      const res = await adctx.request.post(B + '/write', { form: { csrf: adCsrf, created_at: '', submit_id: String(made.length + 1).padStart(32, 'a'), ...form }, maxRedirects: 0 });
      const id = ((res.headers().location || '').match(/id=(\d+)/) || [])[1];
      if (id) made.push(id);
      return { status: res.status(), id };
    };
    const np = await nctx.newPage(); watch(np, '새 글 알림 방문자');
    const box = () => np.locator('.np-box').count();
    const opened = async (p = np) => { await p.waitForLoadState('load'); await p.waitForTimeout(700); };
    // 1. 처음 온 사람: 팝업 없이 지금 마지막 공개 글 번호만 기억
    await np.goto(B + '/'); await opened();
    const base = await np.evaluate(() => localStorage.getItem('np-last'));
    const firstRes = await nctx.request.get(B + '/new-posts');
    const maxPub = (await firstRes.json()).maxId;
    ok((await box()) === 0 && base !== null && Number(base) === maxPub && maxPub > 0, '새 글 알림: 처음 온 사람에게는 안 띄우고 기준 번호만 기억', `${base} / ${maxPub}`);
    const cc = (await nctx.request.get(B + '/new-posts?after=1')).headers()['cache-control'] || '';
    const cc0 = firstRes.headers()['cache-control'] || '';
    ok(/private/.test(cc) && !/public/.test(cc) && /no-store/.test(cc0), '새 글 알림: 조회 결과는 방문자 브라우저에만 저장 (공용 프록시 저장 안 함, 기준점은 저장 안 함)', `${cc} / ${cc0}`);

    // 2. 새 공개 글 3개(일기 + 소설 회차 + 우클릭 금지) + 비공개 글 → 다시 오면 공개 글 3개만, 스포일러·우클릭 금지 글 앞부분은 안 보임
    const n1 = await write({ category: DIARY, title: '새 글 알림 시험 일기', content: '<p>앞부분 문장 <span class="spoiler">숨은반전XYZ</span> 뒷부분</p>' });
    // 이 묶음 동안만 소설 연재 카테고리를 더함 (끝에서 되돌림)
    catsOrig = rows("SELECT v FROM settings WHERE k = 'categories'")[0].v;
    const catsTmp = JSON.stringify([...JSON.parse(catsOrig), { key: 'npnv', name: '연재', game: false, novel: true }]);
    d1(`UPDATE settings SET v = '${catsTmp.replace(/'/g, "''")}' WHERE k = 'categories'`);
    const n2 = await write({ category: 'npnv', title: '새 회차 제목', content: '<p>회차 본문 시작</p>', series: '달팽이 기사단' });
    const n3 = await write({ category: DIARY, title: '새 글 비공개 QQQ', content: '<p>비공개 본문</p>', is_private: '1' });
    const n4 = await write({ category: DIARY, title: '우클릭 금지 새 글', content: '<p>복사금지본문ZZZ 문장</p>', no_copy: '1' });
    ok(n1.id && n2.id && n3.id && n4.id, '새 글 알림: (준비) 글 4개 저장');
    await np.goto(B + '/list'); await opened();
    const t2 = await np.locator('.np-box').innerText().catch(() => '');
    ok(t2.includes('새 글 3개') && t2.includes('일기 > 새 글 알림 시험 일기') && t2.includes('달팽이 기사단 > 새 회차 제목') && !t2.includes('소설 >')
      && !t2.includes('QQQ') && !t2.includes('숨은반전') && t2.includes('앞부분 문장') && t2.includes('모두 확인') && t2.includes('오늘 하루 안 보기'),
      '새 글 알림: 공개 글만 (소설은 작품명 > 회차 제목), 스포일러는 가림', t2.replace(/\n+/g, ' | '));
    ok(t2.includes('일기 > 우클릭 금지 새 글') && !t2.includes('ZZZ'), '새 글 알림: 우클릭 금지 글은 제목·날짜만 (글 목록처럼 앞부분 숨김)', t2.replace(/\n+/g, ' | '));
    const raw = await (await nctx.request.get(B + '/new-posts?after=0')).text();
    ok(!raw.includes('QQQ') && !raw.includes('비공개 일기') && !raw.includes('숨은반전') && !raw.includes('ZZZ'), '새 글 알림: 조회 주소에 비공개 글·스포일러·우클릭 금지 글 앞부분이 없음', raw.slice(0, 200));

    // 3. × = 이번 방문 동안만 (새 탭 = 새 방문이면 다시 뜸)
    await np.click('.np-box .nt-close'); await np.waitForTimeout(300);
    await np.goto(B + '/'); await opened();
    const afterX = await box();
    const np2 = await nctx.newPage(); watch(np2, '새 글 알림 방문자 2');
    await np2.goto(B + '/'); await opened(np2);
    ok(afterX === 0 && (await np2.locator('.np-box').count()) === 1, '새 글 알림: × 는 이번 방문 동안만 닫음', `${afterX}`);

    // 4. 오늘 하루 안 보기 = 오늘만 (본 것으로 치지 않아 다음 날 다시 뜸)
    await np2.click('.np-box .nt-snooze'); await np2.waitForTimeout(300);
    const np3 = await nctx.newPage(); watch(np3, '새 글 알림 방문자 3');
    await np3.goto(B + '/'); await opened(np3);
    const snoozed = await np3.locator('.np-box').count();
    await np3.evaluate(() => localStorage.setItem('np-snooze', '2000-1-1'));
    await np3.goto(B + '/list'); await opened(np3);
    ok(snoozed === 0 && (await np3.locator('.np-box').count()) === 1 && (await np3.evaluate(() => localStorage.getItem('np-last'))) === base,
      '새 글 알림: 오늘 하루 안 보기는 오늘만 (다음 날 같은 글이 다시 뜸)', `${snoozed}`);

    // 5. 모두 확인 = 여기까지 봤음 (그 뒤 글만). 다른 탭이 더 뒤까지 확인했으면 더 작은 값으로 덮어쓰지 않음
    const np3b = await nctx.newPage(); watch(np3b, '새 글 알림 방문자 3b');
    await np3b.goto(B + '/'); await opened(np3b);
    await np3b.click('.np-box .nt-btns .btn:not(.nt-snooze)'); await np3b.waitForTimeout(300);
    const readOne = await np3b.evaluate(() => localStorage.getItem('np-last'));
    const ahead = String(Number(n4.id) + 50);
    await np3b.evaluate((v) => localStorage.setItem('np-last', v), ahead);
    await np3.click('.np-box .nt-btns .btn:not(.nt-snooze)'); await np3.waitForTimeout(300);
    const kept = await np3.evaluate(() => localStorage.getItem('np-last'));
    ok(Number(readOne) === Number(n4.id) && kept === ahead, '새 글 알림: 여러 탭에서 모두 확인해도 더 뒤까지 본 기록을 되돌리지 않음', `${readOne} / ${kept}`);
    await np3.evaluate((v) => localStorage.setItem('np-last', v), String(n4.id));
    const np4 = await nctx.newPage(); watch(np4, '새 글 알림 방문자 4');
    await np4.goto(B + '/'); await opened(np4);
    const seen = await np4.evaluate(() => localStorage.getItem('np-last'));
    ok((await np4.locator('.np-box').count()) === 0 && Number(seen) === Number(n4.id), '새 글 알림: 모두 확인하면 다음엔 안 뜸', `${seen} / ${n4.id}`);

    // 6. 기억한 번호가 망가졌으면(16자리 이상 등) 처음 온 사람처럼 기준을 다시 잡음
    await np4.evaluate(() => localStorage.setItem('np-last', '1234567890123456'));
    const np4b = await nctx.newPage(); watch(np4b, '새 글 알림 방문자 4b');
    await np4b.goto(B + '/list'); await opened(np4b);
    const fixed = await np4b.evaluate(() => localStorage.getItem('np-last'));
    ok((await np4b.locator('.np-box').count()) === 0 && Number(fixed) === Number(n4.id), '새 글 알림: 망가진 기억 번호는 기준을 다시 잡음', fixed);

    // 7. 관리자에게는 안 띄움 (스크립트도 안 넣음)
    await ad.goto(B + '/'); await ad.waitForTimeout(500);
    ok((await ad.locator('script[src*="newposts.js"]').count()) === 0 && (await ad.locator('.np-box').count()) === 0, '새 글 알림: 관리자에게는 안 띄움');

    // 8. 관리자 페이지 「알림」 칸에서 끄면 안 뜨고, 다시 켜면 뜸 (꺼짐 응답은 저장하지 않으므로 켜자마자 같은 주소로 물어도 뜸)
    await ad.goto(B + '/settings?x=1#manage');
    const subName = await ad.locator('#sub-notify').innerText();
    const order = await ad.$$eval('#subpanel-notify h2', (els) => els.map((e) => e.textContent.trim()).join(','));
    const tabs = await ad.$$eval('#panel-manage [data-sub]', (els) => els.map((e) => e.textContent.trim()).join(','));
    await ad.locator('#new-posts input[name=on]').uncheck();
    await Promise.all([ad.waitForNavigation(), ad.click('#new-posts button[type=submit]')]);
    const offNotice = (await ad.locator('#new-posts .notice').innerText().catch(() => '')) === '저장했습니다.' && (await ad.locator('#subpanel-notify').isVisible());
    const np5 = await nctx.newPage(); watch(np5, '새 글 알림 방문자 5');
    await np5.goto(B + '/'); await np5.evaluate(() => localStorage.setItem('np-last', '1'));
    await np5.goto(B + '/list'); await opened(np5);
    const offCount = await np5.locator('.np-box').count();
    const offRes = await nctx.request.get(B + '/new-posts?after=2');
    const offJson = await offRes.json();
    const offCc = offRes.headers()['cache-control'] || '';
    const offCc0 = (await nctx.request.get(B + '/new-posts')).headers()['cache-control'] || '';
    await ad.goto(B + '/settings#manage');
    await ad.locator('#new-posts input[name=on]').check();
    await Promise.all([ad.waitForNavigation(), ad.click('#new-posts button[type=submit]')]);
    const np5b = await nctx.newPage(); watch(np5b, '새 글 알림 방문자 5b');
    await np5b.goto(B + '/'); await np5b.evaluate(() => localStorage.setItem('np-last', '1'));
    await np5b.goto(B + '/list'); await opened(np5b);
    ok(subName.trim() === '알림' && order === '새 글 알림' && tabs === '알림,사진 정리,보안,업데이트' && offNotice && offCount === 0 && offJson.off === true && /no-store/.test(offCc) && /no-store/.test(offCc0) && (await np5b.locator('.np-box').count()) === 1,
      '새 글 알림: 관리 → 알림(맨 앞 칸)에서 끄고 켜기 (꺼짐 응답은 저장 안 해 켜면 바로 뜸)', JSON.stringify({ subName, order, tabs, offNotice, offCount, offJson, offCc, offCc0 }));

    // 휴대폰: ☰ 메뉴를 열면 팝업을 숨기고, 닫으면 다시 보임
    await np5b.setViewportSize({ width: 390, height: 844 });
    const pop = [await np5b.locator('.np-box').isVisible()];
    await np5b.click('#side-toggle'); await np5b.waitForTimeout(400);
    pop.push(await np5b.locator('.np-box').isVisible());
    await np5b.click('#side-toggle'); await np5b.waitForTimeout(400);
    pop.push(await np5b.locator('.np-box').isVisible());
    ok(pop.join() === 'true,false,true', '새 글 알림: 휴대폰에서 메뉴를 열면 팝업을 숨기고, 닫으면 다시 보임', pop.join());

    // 9. 설정 저장: 관리자가 아니거나 보안 토큰이 틀리면 거절
    const forged = await nctx.request.post(B + '/settings/new-posts', { form: { csrf: 'x', on: '' }, maxRedirects: 0 });
    const badTok = await adctx.request.post(B + '/settings/new-posts', { form: { csrf: 'bad-token', on: '' }, maxRedirects: 0 });
    const stillOn = (await (await nctx.request.get(B + '/new-posts?after=4')).json()).off !== true;
    ok(forged.status() === 303 && (forged.headers().location || '').startsWith('/login') && badTok.status() === 400 && stillOn, '새 글 알림: 관리자 아니거나 보안 토큰이 틀리면 설정을 못 바꿈', `${forged.status()} / ${badTok.status()}`);
    // 10. 로그아웃·비밀번호 변경 뒤에는 그대로 「보안」 칸이 열림. 로그인 화면에는 스크립트를 넣지 않음 (설치 화면은 1번 묶음에서 확인)
    const opens = [];
    for (const q of ['loggedout=1', 'pwchanged=1', 'pwerr=wrong']) {
      await ad.goto(B + '/settings?' + q + '#manage');
      opens.push(await ad.$$eval('#panel-manage [data-subpanel]', (l) => l.filter((x) => x.offsetParent).map((x) => x.dataset.subpanel).join()));
    }
    ok(opens.every((x) => x === 'security'), '새 글 알림: 로그아웃·비밀번호 변경 뒤에는 「보안」 칸이 열림', opens.join());
    const scripts = [];
    for (const u of ['/login', '/list']) scripts.push((await (await nctx.request.get(B + u)).text()).includes('/assets/newposts.js'));
    ok(scripts.join() === 'false,true', '새 글 알림: 로그인 화면에는 스크립트를 넣지 않음', scripts.join());
    for (const id of made.splice(0)) await adctx.request.post(B + '/delete', { form: { csrf: adCsrf, id }, maxRedirects: 0 });
    } finally {
      // 중간에 멈춰도 뒤 시험이 깨지지 않게 정리 (남은 글은 DB에서 바로 지움)
      d1("DELETE FROM settings WHERE k = 'new_post_notify'");
      if (made.length) d1(`DELETE FROM posts WHERE id IN (${made.map(Number).join(',')}); DELETE FROM post_images WHERE post_id IN (${made.map(Number).join(',')}); DELETE FROM settings WHERE k = 'post_counts'`);
      if (catsOrig !== null) d1(`UPDATE settings SET v = '${catsOrig.replace(/'/g, "''")}' WHERE k = 'categories'; DELETE FROM series_info WHERE category = 'npnv'`);
      await nctx.close(); await adctx.close();
    }
  }

  // ---------- 22-6. 설정 화면: 버튼 글자색·미리보기, 휴대폰 알림 자리 ----------
  {
    const adctx = await b.newContext({ userAgent: UA, storageState: await A.context().storageState() }), nctx = await b.newContext({ userAgent: UA });
    let made = '';
    try {
      const ad = await adctx.newPage(); watch(ad, '버튼 글자색 관리자');
      const openAccent = async () => { await ad.goto('about:blank'); await ad.goto(B + '/settings#design'); await ad.click('#sub-accent'); }; // (# 뒤만 다르면 화면을 새로 받지 않으므로)
      const V6 = await nctx.newPage(); watch(V6, '버튼 글자색 방문자');
      // 포인트 색 버튼 세 곳(프로필 메뉴·이미지 넣기 창 확인·오늘 하루 안 보기)의 글자색을 라이트·다크에서 읽음
      const inks = async () => {
        await V6.goto(B + '/list');
        const out = [];
        for (const how of ['light', 'dark', 'os-dark']) {
          await V6.emulateMedia({ colorScheme: how === 'os-dark' ? 'dark' : 'light' });
          out.push(await V6.evaluate((how) => {
            const d = document.documentElement;
            if (how === 'os-dark') d.removeAttribute('data-theme'); else d.setAttribute('data-theme', how);
            const box = document.createElement('div');
            box.innerHTML = '<a class="profile-link">가</a><div class="ig-ft"><button class="ig-ok">가</button></div><div class="nt-btns"><button class="btn nt-snooze">가</button></div>';
            document.body.appendChild(box);
            const c = [...box.querySelectorAll('.profile-link, .ig-ok, .nt-snooze')].map((e) => getComputedStyle(e).color);
            box.remove();
            return new Set(c).size === 1 ? { 'rgb(255, 255, 255)': '밝게', 'rgb(22, 23, 26)': '어둡게' }[c[0]] || c[0] : c.join('/');
          }, how));
        }
        await V6.emulateMedia({ colorScheme: null });
        return out.join();
      };
      const setInk = (l, d) => d1(`DELETE FROM settings WHERE k IN ('btn_ink_light', 'btn_ink_dark')${l === null ? '' : `; INSERT INTO settings (k, v) VALUES ('btn_ink_light', '${l}'), ('btn_ink_dark', '${d}')`}`);
      const accentOrig = JSON.parse(d1("SELECT v FROM settings WHERE k = 'accent_color'"))[0].results[0]?.v || '';
      d1("DELETE FROM settings WHERE k = 'accent_color'");
      setInk(null);
      const asIs = await inks();
      const noStyle = !(await V6.content()).includes('--btn-ink');
      setInk('zzz', '<b>');
      const odd = await inks();
      check('버튼 글자색: 설정값이 없거나 이상하면 예전과 같은 색 (라이트 밝게, 다크 어둡게)', asIs === '밝게,어둡게,어둡게' && noStyle && odd === asIs, `${asIs} | ${odd}`);

      // 설정 화면에서 고르기: 미리보기가 바로 따라오고, 보고 있는 모드와 상관없이 두 상자의 색이 각각 맞음
      setInk(null);
      await openAccent();
      const prev = () => ad.$$eval('[data-ac-prev] .ac-box', (bs) => {
        const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const hex = (s) => { cv.fillStyle = s; cv.fillRect(0, 0, 1, 1); return [...cv.getImageData(0, 0, 1, 1).data].slice(0, 3).map((x) => x.toString(16).padStart(2, '0')).join(''); };
        return bs.map((x) => { const t = x.querySelector('.ac-btn'); const g = (e, k) => hex(getComputedStyle(e)[k]); return [g(x, 'backgroundColor'), g(x.querySelector('.ac-cat'), 'color'), g(t, 'backgroundColor'), g(t, 'color')].join(' '); }).join(' | ');
      });
      const seen = [await prev()];
      await ad.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark')); seen.push(await prev());
      await ad.selectOption('[name=btn_ink_light]', 'dark'); await ad.selectOption('[name=btn_ink_dark]', 'light'); seen.push(await prev());
      await ad.fill('[name=accent_color]', '#ff0000'); seen.push(await prev());
      await ad.locator('[data-color-pick]').first().evaluate((e) => { e.value = '#0000ff'; e.dispatchEvent(new Event('input', { bubbles: true })); }); seen.push(await prev());
      await ad.click('#accent-color [data-color-reset]'); seen.push(await prev());
      const D = 'ffffff 7044c4 7044c4 ffffff | 16171a a98bf0 a98bf0 16171a', S2 = 'ffffff 7044c4 7044c4 16171a | 16171a a98bf0 a98bf0 ffffff';
      check('포인트 색상 미리보기: 기본색·글자색·코드 입력·색 고르기·기본값 버튼을 바로 따라옴 (보는 모드와 무관)',
        JSON.stringify(seen) === JSON.stringify([D, D, S2, 'ffffff ff0000 ff0000 16171a | 16171a ff6666 ff6666 ffffff', 'ffffff 0000ff 0000ff 16171a | 16171a 6666ff 6666ff ffffff', S2]), seen.join(' // '));

      // 포인트 색상은 기본값 그대로, 글자색만 바꿔 저장
      const save = () => Promise.all([ad.waitForNavigation(), ad.click('[data-save-actions] button[type=submit]')]);
      const picked = () => ad.$$eval('[name=btn_ink_light], [name=btn_ink_dark]', (l) => l.map((x) => x.value).join());
      const got = [];
      for (const [l, d] of [['dark', 'light'], ['dark', 'dark'], ['light', 'light'], ['light', 'dark']]) {
        await openAccent();
        await ad.selectOption('[name=btn_ink_light]', l); await ad.selectOption('[name=btn_ink_dark]', d);
        await save();
        await ad.goto(B + '/settings');
        got.push(`${await picked()}=${await inks()}`);
      }
      const accentRow = JSON.parse(d1("SELECT v FROM settings WHERE k = 'accent_color'"))[0].results[0].v;
      check('버튼 글자색: 네 가지 조합이 저장되고 버튼 세 곳에 맞게 나옴 (포인트 색상은 기본값 그대로)',
        got.join(' ') === 'dark,light=어둡게,밝게,밝게 dark,dark=어둡게,어둡게,어둡게 light,light=밝게,밝게,밝게 light,dark=밝게,어둡게,어둡게' && accentRow === '', got.join(' '));
      // 포인트 색상도 함께 바꾼 경우
      d1("INSERT OR REPLACE INTO settings (k, v) VALUES ('accent_color', '#ff0000')"); setInk('dark', 'light');
      const both = await inks();
      const accents = await V6.evaluate(() => ['light', 'dark'].map((t) => { document.documentElement.setAttribute('data-theme', t); const e = document.createElement('a'); e.className = 'profile-link'; document.body.appendChild(e); const c = getComputedStyle(e).backgroundColor; e.remove(); return c; }).join(' '));
      check('버튼 글자색: 포인트 색상과 함께 바꿔도 둘 다 적용', both === '어둡게,밝게,밝게' && accents.startsWith('rgb(255, 0, 0) ') && !accents.endsWith('rgb(255, 0, 0)'), `${both} ${accents}`);
      // 저장이 실패해 다시 그린 화면에도 고른 값이 남음. 목록에 없는 값은 기본값으로 저장
      setInk('light', 'dark');
      await openAccent();
      await ad.selectOption('[name=btn_ink_light]', 'dark'); await ad.selectOption('[name=btn_ink_dark]', 'light');
      await ad.evaluate(() => { document.querySelector('input[name=site_title]').required = false; document.querySelector('input[name=site_title]').value = ' '; });
      await save();
      const kept = [(await ad.content()).includes('사이트 제목을 입력하세요'), await picked(), await prev()];
      await openAccent();
      await ad.evaluate(() => document.querySelectorAll('[name=btn_ink_light], [name=btn_ink_dark]').forEach((s) => { s.options[0].value = '"><i>'; s.selectedIndex = 0; }));
      await save();
      const stored = JSON.parse(d1("SELECT k, v FROM settings WHERE k LIKE 'btn_ink_%' ORDER BY k"))[0].results.map((r) => r.v).join();
      check('버튼 글자색: 저장이 실패해도 고른 값이 남고, 이상한 값은 기본값으로 저장', kept[0] && kept[1] === 'dark,light' && /^ffffff ff0000 ff0000 16171a \| 16171a ff6666 ff6666 ffffff$/.test(kept[2]) && stored === 'dark,light', JSON.stringify([kept, stored]));
      d1(`INSERT OR REPLACE INTO settings (k, v) VALUES ('accent_color', '${accentOrig}')`); setInk(null);

      // 휴대폰: 새 글 7개·댓글 7개 알림이 위쪽 아이콘과 「맨 위로」 버튼을 가리지 않음
      const csrf = (await ad.goto(B + '/settings'), await ad.getAttribute('input[name=csrf]', 'value'));
      const cat = JSON.parse(d1("SELECT v FROM settings WHERE k = 'categories'"))[0].results[0].v;
      const key = JSON.parse(cat)[0].key;
      const from = JSON.parse(d1('SELECT COALESCE(MAX(id), 0) AS n FROM posts'))[0].results[0].n;
      for (let i = 1; i <= 7; i++) await adctx.request.post(B + '/write', { form: { csrf, category: key, title: `휴대폰 알림 시험 ${i} 제목이 두 줄로 넘어갈 만큼 긴 글입니다`, content: '<p>' + '본문입니다 '.repeat(20) + '</p>' + '<p>줄</p>'.repeat(60), created_at: '', submit_id: String(i).padStart(32, 'd') }, maxRedirects: 0 });
      made = `id > ${from}`;
      const pid = JSON.parse(d1('SELECT MAX(id) AS n FROM posts'))[0].results[0].n;
      const cmtFrom = JSON.parse(d1('SELECT COALESCE(MAX(id), 0) AS n FROM comments'))[0].results[0].n;
      d1(Array.from({ length: 7 }, (_, i) => `INSERT INTO comments (post_id, name, content, created_at) VALUES (${pid}, '손님${i}', '${'댓글 내용입니다 '.repeat(8)}', '2026-01-01 00:00:0${i}')`).join('; '));
      const vctx = await b.newContext({ userAgent: UA }); // 앞에서 받아 둔 「새 글 없음」 응답(1분 저장)을 쓰지 않는 새 방문자
      const place = async (ctx, sel, w, hh) => {
        const p = await ctx.newPage(); watch(p, '휴대폰 알림'); await p.setViewportSize({ width: w, height: hh });
        await p.goto(B + '/robots.txt'); await p.evaluate((n) => localStorage.setItem('np-last', String(n)), from);
        await p.goto(B + '/post?id=' + pid); await p.waitForSelector(sel);
        await p.evaluate(() => window.scrollTo(0, 900)); await p.waitForSelector('.to-top.show'); await p.waitForTimeout(500);
        const m = await p.evaluate((sel) => {
          const r = (q) => document.querySelector(q).getBoundingClientRect();
          const n = r(sel), t = r('.to-top'), head = r('.side'), l = document.querySelector(sel + ' .nt-list');
          return { gap: Math.round(t.top - n.bottom), top: Math.round(n.top - head.bottom), items: l.children.length, scroll: l.scrollHeight > l.clientHeight, listH: Math.round(l.clientHeight), more: (document.querySelector(sel + ' .nt-more') || {}).textContent, inX: n.left >= 0 && n.right <= innerWidth };
        }, sel);
        await p.close();
        return m;
      };
      const ph = [await place(vctx, '.np-box', 360, 560), await place(adctx, '#notify', 360, 560), await place(vctx, '.np-box', 390, 844)];
      check('휴대폰 알림(새 글·관리자 새 댓글): 「맨 위로」 버튼 12px 위, 위쪽 아이콘 줄을 가리지 않고 목록은 안에서 스크롤',
        ph.every((m) => m.gap === 12 && m.top >= 0 && m.items === 5 && m.scroll && m.inX) && ph[0].listH <= 196 && ph[2].listH <= 296 && ph[0].more === '외 2개', JSON.stringify(ph));
      const pc = await (async () => { const p = await vctx.newPage(); await p.setViewportSize({ width: 1300, height: 900 }); await p.goto(B + '/list'); await p.waitForSelector('.np-box'); await p.waitForTimeout(400); const m = await p.evaluate(() => { const r = document.querySelector('.np-box').getBoundingClientRect(); return [Math.round(innerHeight - r.bottom), document.querySelector('.np-box .nt-list').clientHeight]; }); await p.close(); return m; })();
      check('PC 새 글 알림: 오른쪽 아래(아래에서 78px), 목록은 330px 까지', pc[0] === 78 && pc[1] <= 330, pc.join());
      // 여러 폭에서: 보통 화면은 알림이 「맨 위로」 12px 위에 있고 위쪽 아이콘을 가리지 않음
      {
        const SIZES = [[390, 844], [820, 1180], [1024, 768], [1180, 820], [1280, 720], [1536, 864]];
        const seriesName = '알림 자리 시험 작품';
        const catsOld = cat;
        const load = async (ctx, url, sel) => {
          const p = await ctx.newPage(); watch(p, '알림 자리');
          await p.goto(B + '/robots.txt'); await p.evaluate((n) => localStorage.setItem('np-last', String(n)), from);
          await p.goto(B + url); await p.waitForSelector(sel);
          return p;
        };
        const at = async (p, w, hh, bottom) => {
          await p.setViewportSize({ width: w, height: hh }); await p.waitForTimeout(150);
          await p.evaluate((x) => window.scrollTo(0, x ? document.documentElement.scrollHeight : 0), bottom); await p.waitForTimeout(350);
          return p.evaluate(() => {
            const s = document.querySelector('.notify-stack'), box = s.getBoundingClientRect(), top = document.querySelector('.to-top').getBoundingClientRect();
            const seen = (q) => [...document.querySelectorAll(q)].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.top >= 0 && r.bottom <= innerHeight; });
            const free = (e) => { const r = e.getBoundingClientRect(); return [[.5, .5], [.05, .1], [.95, .1], [.05, .9], [.95, .9]].every(([x, y]) => { const t = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y); return t && !s.contains(t); }); };
            const icons = seen('.side .icon-btn, .side-burger');
            return { top: Math.round(box.top), gap: Math.round(innerHeight - box.bottom), toTop: document.querySelector('.to-top.show') ? Math.round(top.top - box.bottom) : null, icons: icons.length, iconsFree: icons.every(free) };
          });
        };
        try {
          d1(`UPDATE settings SET v = '${JSON.stringify([...JSON.parse(cat), { key: 'ntnv', name: '연재', game: false, novel: true }]).replace(/'/g, "''")}' WHERE k = 'categories'; INSERT INTO posts (category, title, content, excerpt, series, created_at, updated_at) VALUES ('ntnv', '1화', '<p>글</p>', '글', '${seriesName}', '2024-01-01 00:00:00', '2024-01-01 00:00:00')`);
          const bad = [];
          let seenTop = 0;
          for (const [who, ctx, sel] of [['관리자', adctx, '#notify'], ['방문자', vctx, '.np-box']]) for (const url of ['/list', '/post?id=' + pid]) {
            const p = await load(ctx, url, sel);
            for (const [w, hh] of SIZES) for (const bottom of [false, true]) {
              const m = await at(p, w, hh, bottom);
              if (m.toTop !== null) seenTop++;
              if (m.gap !== (w <= 760 ? 72 : 78) || (m.toTop !== null && m.toTop !== 12) || !m.iconsFree || (!bottom && !m.icons)) bad.push([who, url, w, bottom, JSON.stringify(m)].join(' '));
            }
            await p.close();
          }
          check('알림 자리(폭 390~1536, 맨 위·맨 아래, 관리자·방문자): 글 목록·글 보기에서 「맨 위로」 12px 위, 위쪽 아이콘을 가리지 않음', !bad.length && seenTop >= 12, bad.slice(0, 4).join(' | ') || String(seenTop));
          // 편집 화면에는 새 댓글·새 버전·서버 오류 알림이 모두 없고, 그 뒤 글 목록에서는 다시 나옴
          d1(`INSERT OR REPLACE INTO settings (k, v) VALUES ('update_notice', '{"at":${Date.now()},"latest":"9.9.9"}'), ('error_unseen', '1')`);
          const p = await adctx.newPage(); watch(p, '편집 화면 알림');
          const badEdit = [];
          for (const [url, title] of [['/settings', '설정'], ['/about/edit', '프로필 페이지 편집'], ['/home/edit', '첫 페이지 편집'], ['/write', '새 글'], ['/write?id=' + pid, '글 수정'],
            ['/series/edit?cat=ntnv&series=' + encodeURIComponent(seriesName), '작품 정보 편집'], ['/settings/images', '사진 정리'], ['/settings/errors', '서버 오류 기록']]) {
            const res = await p.goto(B + url); await p.waitForTimeout(200);
            const onEdit = await p.locator('.notify, .notify-stack').count(), right = res.status() === 200 && (await p.title()).includes(title);
            await p.goto(B + '/list');
            const onList = await p.evaluate(() => [...document.querySelectorAll('.notify')].map((e) => e.id).join());
            if (!right || onEdit || onList !== 'notify-error,notify-update,notify') badEdit.push([title, right, onEdit, onList].join(' '));
          }
          await p.close();
          check('편집 화면 8곳에는 알림 세 가지가 뜨지 않고, 그 뒤 글 목록에서는 다시 나옴', !badEdit.length, badEdit.join(' | '));
        } finally { d1(`DELETE FROM settings WHERE k IN ('update_notice', 'error_unseen'); DELETE FROM posts WHERE category = 'ntnv'; UPDATE settings SET v = '${catsOld.replace(/'/g, "''")}' WHERE k = 'categories'`); }
      }
      // 관리자 알림이 겹칠 때(새 버전 + 새 댓글, 서버 오류까지 세 개): 댓글 목록이 줄어 맨 위 알림이 아이콘 줄을 덮거나 화면 밖으로 나가지 않음
      {
        const stacked = [];
        const p = await adctx.newPage(); watch(p, '겹친 알림');
        const see = async (w, hh) => {
          await p.setViewportSize({ width: w, height: hh }); await p.goto(B + '/post?id=' + pid);
          await p.waitForSelector('#notify'); await p.evaluate(() => window.scrollTo(0, 900)); await p.waitForTimeout(400);
          return p.evaluate(() => {
            const all = [...document.querySelectorAll('.notify')]; const y = (e) => e.getBoundingClientRect();
            const btns = all.flatMap((n) => [...n.querySelectorAll('.nt-head strong, button, .nt-go')]).map(y);
            return { n: all.length, top: Math.round(y(all[0]).top), bar: Math.round(y(document.querySelector('.side')).bottom), list: document.querySelector('#notify .nt-list').clientHeight, seen: btns.every((r) => r.top >= 0 && r.bottom <= innerHeight) };
          });
        };
        try {
          d1(`INSERT OR REPLACE INTO settings (k, v) VALUES ('update_notice', '{"at":${Date.now()},"latest":"9.9.9"}')`);
          for (const [w, hh] of [[390, 780], [360, 560], [1024, 768], [1366, 657]]) stacked.push(await see(w, hh));
          d1(`INSERT OR REPLACE INTO settings (k, v) VALUES ('error_unseen', '1')`);
          for (const [w, hh] of [[390, 780], [390, 664], [360, 560], [1300, 900], [1024, 768], [1366, 657]]) stacked.push(await see(w, hh));
        } finally { d1("DELETE FROM settings WHERE k IN ('update_notice', 'error_unseen')"); await p.close(); }
        const [a2, b2, t2, n2, a3, b3, c3, pc3, t3, n3] = stacked;
        check('관리자 알림 두 개·세 개(휴대폰·태블릿·노트북·PC): 아이콘 줄을 덮지 않고, 작은 화면에서 세 개여도 제목과 버튼이 모두 보임. 화면이 높으면 목록은 330px 그대로',
          [a2, b2, t2, n2].every((m) => m.n === 2) && [a3, b3, c3, pc3, t3, n3].every((m) => m.n === 3) && [a2, b2, t2, a3, b3, t3].every((m) => m.top >= m.bar) && stacked.every((m) => m.seen)
          && a2.list === 273 && c3.list >= 90 && pc3.list === 330, JSON.stringify(stacked));
      }
      await vctx.close();
      d1(`DELETE FROM comments WHERE id > ${cmtFrom}`);

      // 카테고리: 글 수가 없음·한 자리~세 자리여도 이름 칸 폭이 같음
      await ad.setViewportSize({ width: 1300, height: 900 }); await ad.goto('about:blank'); await ad.goto(B + '/settings#category');
      const ws = await ad.evaluate(() => { const r = document.querySelector('.cat-row'); return ['글 없음', '글 3개', '글 12개', '글 123개', '글 999개'].map((t) => { r.querySelector('.cat-count').textContent = t; return r.querySelector('.cat-name').getBoundingClientRect().width; }); });
      check('카테고리: 글 수가 달라도 이름 칸 폭이 같음 (PC, 세 자리까지)', new Set(ws).size === 1, ws.join());
    } finally {
      if (made) d1(`DELETE FROM comments WHERE post_id IN (SELECT id FROM posts WHERE ${made}); DELETE FROM post_images WHERE post_id IN (SELECT id FROM posts WHERE ${made}); DELETE FROM posts WHERE ${made}; DELETE FROM settings WHERE k = 'post_counts'`);
      await adctx.close(); await nctx.close();
    }
  }

  // ---------- 23. "비밀번호를 잊었어요"로 다시 설치하면 예전 로그인은 모두 끊김 ----------
  // README 의 복구 명령을 README 순서 그대로 한 줄씩 실행. 어느 줄 뒤에 멈춰도 예전 열쇠로는 관리자 자리를 못 가짐
  const RESET = [
    "INSERT OR REPLACE INTO settings (k, v) VALUES ('install_key', lower(hex(randomblob(16))))",
    "DELETE FROM settings WHERE k = 'admin_hash'",
    "SELECT v FROM settings WHERE k = 'install_key'",
  ];
  const OLD_KEY = 'fedcba9876543210fedcba9876543210';
  d1(`INSERT OR REPLACE INTO settings (k, v) VALUES ('install_key', '${OLD_KEY}')`); // 예전 열쇠가 남아 있는 DB (끝내지 않은 재발급 등)
  const adminCount = () => JSON.parse(d1("SELECT COUNT(*) AS n FROM settings WHERE k = 'admin_hash'"))[0].results[0].n;
  const tryInstall = (key, pw) => V.evaluate(async ([key, pw]) => {
    const f = new FormData(); f.set('key', key); f.set('password', pw); f.set('password2', pw);
    await fetch('/install', { method: 'POST', body: f });
  }, [key, pw]);
  await A.goto(B + '/list');
  const wasAdmin = await A.locator('a[aria-label="설정"]').count() === 1;
  const hashBefore = JSON.parse(d1("SELECT v FROM settings WHERE k = 'admin_hash'"))[0].results[0]?.v;
  let newKey = null;
  for (let i = 0; i < RESET.length; i++) {
    const out = JSON.parse(d1(RESET[i]))[0].results;
    if (/^SELECT/.test(RESET[i])) newKey = out[0]?.v;
    await V.goto(B + '/robots.txt');
    await tryInstall(OLD_KEY, 'intruder-pass-' + i);
    await tryInstall('', 'intruder-pass-' + i);
    const h = JSON.parse(d1("SELECT v FROM settings WHERE k = 'admin_hash'"))[0].results[0]?.v;
    check(`복구 명령 ${i + 1}번째 줄 뒤에 멈춰도 예전 열쇠·열쇠 없이는 관리자 비밀번호를 정하지 못함`, i === 0 ? h === hashBefore : h === undefined, h ? (h === hashBefore ? "예전 비밀번호" : "새로 정해짐") : "없음");
  }
  await A.goto(B + '/list');
  r = await A.goto(B + '/write');
  check('비밀번호를 지운 동안에는 예전 쿠키도 관리자가 아님', wasAdmin && await A.locator('a[aria-label="설정"]').count() === 0 && !/\/write/.test(A.url()), A.url());
  check('콘솔에서 새로 만든 설치 열쇠는 32자리 16진수이고 예전 열쇠와 다름', /^[0-9a-f]{32}$/.test(newKey || '') && newKey !== OLD_KEY, String(newKey));
  const PW3 = 'e2e-admin-pass-3';
  await V.goto(B + '/robots.txt');
  await V.goto(B + '/install#' + newKey);
  check('사이트주소/install#열쇠 로 열면 열쇠가 채워짐', await V.inputValue('input[name=key]').catch(() => '') === newKey);
  await V.fill('input[name=password]', PW3); await V.fill('input[name=password2]', PW3);
  await Promise.all([V.waitForNavigation(), V.click('button[type=submit]')]);
  check('새 열쇠로 관리자 비밀번호를 정함', adminCount() === 1);
  await A.goto(B + '/list');
  check('새 비밀번호를 정한 뒤에도 예전 로그인은 끊긴 채', await A.locator('a[aria-label="설정"]').count() === 0);
  await A.goto(B + '/login'); await A.fill('input[name=password]', PW3); await Promise.all([A.waitForNavigation(), A.click('button[type=submit]')]);
  check('새 비밀번호로 로그인', await A.locator('a[aria-label="설정"]').count() === 1);
  await V.goto(B + '/login'); await V.fill('input[name=password]', PW2); await Promise.all([V.waitForNavigation(), V.click('button[type=submit]')]);
  check('다시 설치한 뒤 예전 비밀번호로는 로그인 못 함', await V.locator('a[aria-label="설정"]').count() === 0);
  check('다시 설치한 뒤 열쇠가 지워짐', JSON.parse(d1("SELECT COUNT(*) AS n FROM settings WHERE k = 'install_key'"))[0].results[0].n === 0);

  // ---------- 결과 ----------
  const failed = results.filter((x) => !x.ok);
  console.log(`\n총 ${results.length}개 중 통과 ${results.length - failed.length}, 실패 ${failed.length}`);
  console.log('브라우저 오류:', pageErrors.length ? '\n  ' + pageErrors.join('\n  ') : '0');
  const serverErrors = server.log().split('\n').filter((l) => /D1_ERROR|TypeError|ReferenceError|Uncaught/.test(l));
  console.log('서버 오류:', serverErrors.length ? '\n  ' + serverErrors.join('\n  ') : '0');
  await b.close();
  try { process.kill(-server.srv.pid); } catch { /* 이미 꺼짐 */ }
  fs.rmSync(STATE, { recursive: true, force: true });
  process.exit(failed.length || pageErrors.length || serverErrors.length ? 1 : 0);
})().catch((e) => {
  console.error('시험 스크립트 오류', e);
  try { if (liveServer) process.kill(-liveServer.pid); } catch { /* 이미 꺼짐 */ }
  process.exit(1);
});
