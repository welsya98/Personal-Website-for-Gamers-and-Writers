// 구조 정리 전후 비교용: 고정된 데이터로 사이트를 띄워 주요 화면의 HTML·스크린샷을 폴더에 저장.
// node snapshot.cjs <저장 폴더>      → 찍기
// node snapshot.cjs --diff <폴더A> <폴더B> → 비교
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SITE = path.join(__dirname, '..', 'site');
const PORT = Number(process.env.SNAP_PORT || 8898);
const B = `http://localhost:${PORT}`;
const PW = 'snap-admin-pass-1';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';

const normalize = (s) => s
  .replace(/(name="csrf" value=")[^"]*/g, '$1~')
  .replace(/(data-csrf=")[^"]*/g, '$1~')
  .replace(/("csrf":")[^"]*/g, '$1~')
  .replace(/(name="submit_id" value=")[^"]*/g, '$1~')
  .replace(/(nonce=")[^"]*/g, '$1~')
  .replace(/('nonce-)[^']*/g, '$1~')
  .replace(/\b20\d\d-\d\d-\d\dT\d\d:\d\d\b/g, '~dt')
  .replace(/(name="base_updated" value=")[^"]*/g, '$1~')
  .replace(/\?v=\d+/g, '?v=~');

async function diff(a, b) {
  const names = [...new Set([...fs.readdirSync(a), ...fs.readdirSync(b)])].sort();
  let bad = 0;
  const br = await chromium.launch();
  const pg = await br.newPage();
  for (const n of names) {
    const pa = path.join(a, n), pb = path.join(b, n);
    if (!fs.existsSync(pa) || !fs.existsSync(pb)) { console.log('없음 ', n); bad++; continue; }
    const x = fs.readFileSync(pa), y = fs.readFileSync(pb);
    if (x.equals(y)) continue;
    if (n.endsWith('.png')) {
      const px = await pg.evaluate(async ([u, v]) => {
        const load = (s) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + s; });
        const [i1, i2] = await Promise.all([load(u), load(v)]);
        if (i1.width !== i2.width || i1.height !== i2.height) return `크기 ${i1.width}x${i1.height} → ${i2.width}x${i2.height}`;
        const c = document.createElement('canvas'); c.width = i1.width; c.height = i1.height;
        const g = c.getContext('2d');
        g.drawImage(i1, 0, 0); const d1 = g.getImageData(0, 0, c.width, c.height).data;
        g.clearRect(0, 0, c.width, c.height); g.drawImage(i2, 0, 0); const d2 = g.getImageData(0, 0, c.width, c.height).data;
        let n = 0; for (let k = 0; k < d1.length; k += 4) if (d1[k] !== d2[k] || d1[k + 1] !== d2[k + 1] || d1[k + 2] !== d2[k + 2]) n++;
        return n;
      }, [x.toString('base64'), y.toString('base64')]);
      if (px === 0) continue;
      console.log('다름 ', n, typeof px === 'number' ? `${px}px` : px); bad++;
    } else {
      const la = x.toString().split('\n'), lb = y.toString().split('\n');
      const i = la.findIndex((l, k) => l !== lb[k]);
      console.log('다름 ', n, `${i + 1}번째 줄\n   - ${(la[i] || '').trim().slice(0, 200)}\n   + ${(lb[i] || '').trim().slice(0, 200)}`); bad++;
    }
  }
  await br.close();
  console.log(bad ? `\n${names.length}개 중 ${bad}개 다름` : `\n${names.length}개 모두 같음`);
  process.exit(bad ? 1 : 0);
}

async function snap(out) {
  fs.mkdirSync(out, { recursive: true });
  const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'site-snap-'));
  const d1 = (sql) => execFileSync('npx', ['wrangler', 'd1', 'execute', 'site', '--local', '--persist-to', STATE, '--json', '--command', sql], { cwd: SITE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const srv = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--persist-to', STATE, '--var', 'UPDATE_GITHUB_BASE:http://127.0.0.1:9'], { cwd: SITE, stdio: 'ignore', detached: true });
  const stop = () => { try { process.kill(-srv.pid); } catch { /* 이미 꺼짐 */ } fs.rmSync(STATE, { recursive: true, force: true }); };
  process.on('exit', stop);
  for (let i = 0; i < 90; i++) {
    if (await fetch(B + '/robots.txt').then(() => true, () => false)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  const br = await chromium.launch();
  const ctx = await br.newContext({ viewport: { width: 1300, height: 900 }, userAgent: UA });
  const A = await ctx.newPage();
  d1("CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT); INSERT OR REPLACE INTO settings (k, v) VALUES ('install_key', '5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a')");
  await A.goto(B + '/install#5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a');
  await A.fill('input[name=password]', PW); await A.fill('input[name=password2]', PW);
  await Promise.all([A.waitForNavigation(), A.click('button[type=submit]')]);
  await A.goto(B + '/login');
  await A.fill('input[name=password]', PW);
  await Promise.all([A.waitForNavigation(), A.click('button[type=submit]')]);

  const cats = [
    { key: 'diary', name: '일기', game: false, novel: false },
    { key: 'game', name: '게임 기록', game: true, novel: false },
    { key: 'c0000000a', name: '연재 소설', game: false, novel: true },
  ];
  d1(`INSERT INTO settings (k, v) VALUES ('site_title', '스냅샷 사이트'), ('site_desc', '구조 정리 비교용'), ('categories', '${JSON.stringify(cats)}')
    ON CONFLICT(k) DO UPDATE SET v = excluded.v; DELETE FROM settings WHERE k = 'post_counts'`);
  const profile = { eyebrow: 'HELLO', nickname: '마누', tagline: '게임하고 글 쓰는 사람', intro: '소개 첫 줄\n둘째 줄',
    likes: [{ label: 'RPG', text: '긴 이야기' }], keywords: ['게임', '소설'], records: [{ year: '2026', title: '사이트 시작', desc: '처음 연 날' }] };
  d1(`INSERT INTO settings (k, v) VALUES ('profile_data', '${JSON.stringify(profile)}'), ('home_html', '<p>첫 페이지 <b>소개</b> 글</p>')
    ON CONFLICT(k) DO UPDATE SET v = excluded.v`);

  await A.goto(B + '/write');
  const tk = await A.inputValue('input[name=csrf]');
  const write = async (f) => A.request.post(B + '/write', { form: { csrf: tk, submit_id: Math.random().toString(16).slice(2).padEnd(32, '0'), ...f }, maxRedirects: 0 });
  await write({ category: 'diary', title: '첫 일기', content: '<p>오늘은 <b>맑음</b>. 등불을 켰다.</p><h2>소제목</h2><ul><li>하나</li><li>둘</li></ul>', created_at: '2026-01-02T10:00' });
  await write({ category: 'diary', title: '비공개 일기', content: '<p>아무도 모르는 이야기</p>', is_private: '1', created_at: '2026-01-03T11:00' });
  await write({ category: 'game', title: '별의 잔향 리뷰', content: '<p>진엔딩까지 40시간.</p><blockquote>명작</blockquote>', game_title: '별의 잔향', platform: 'PC', playtime: '40시간', rating: '9', created_at: '2026-02-03T12:00' });
  await write({ category: 'game', title: '우클릭 금지 글', content: '<p>복사 금지 본문</p>', game_title: '달의 뒤편', platform: 'Switch', rating: '7', no_copy: '1', created_at: '2026-02-04T13:00' });
  await write({ category: 'c0000000a', series: '은빛 도서관', episode: '1', title: '1화. 서가', content: '<p>달빛이 창문을 넘어 서가 위로 쏟아졌다.</p>', created_at: '2026-03-01T09:00' });
  await write({ category: 'c0000000a', series: '은빛 도서관', episode: '2', title: '2화. 이름 없는 책', content: '<p>이름 없는 책 한 권이 문을 두드렸다.</p>', created_at: '2026-03-02T09:00' });
  d1("UPDATE posts SET updated_at = created_at, views = id * 3");
  const ids = JSON.parse(d1('SELECT id FROM posts ORDER BY id'))[0].results.map((r) => r.id);

  const V = await (await br.newContext({ viewport: { width: 1300, height: 900 }, userAgent: UA })).newPage();
  const comment = (f, ip) => V.request.post(B + '/comment', { form: { action: 'create', website: '', ...f }, headers: { 'CF-Connecting-IP': ip, Origin: B }, maxRedirects: 0 });
  await V.goto(B + '/post?id=' + ids[2]);
  await comment({ post_id: String(ids[2]), name: '별지기', password: 'pass1234', content: '저도 진엔딩 봤어요!' }, '198.51.100.1');
  await comment({ post_id: String(ids[2]), name: '비밀손님', password: 'pass1234', content: '비밀 내용', secret: '1' }, '198.51.100.2');
  await A.goto(B + '/post?id=' + ids[2]);
  const cids = JSON.parse(d1('SELECT id FROM comments ORDER BY id'))[0].results.map((r) => r.id);
  await A.request.post(B + '/comment', { form: { csrf: tk, action: 'create', post_id: String(ids[2]), parent_id: String(cids[0]), content: '고마워요' }, headers: { Origin: B }, maxRedirects: 0 });
  d1("UPDATE comments SET created_at = '2026-02-05 08:00:00', updated_at = NULL");

  const pages = [
    ['home', '/'], ['list', '/list'], ['list-diary', '/list?cat=diary'], ['list-game', '/list?cat=game'], ['list-novel', '/list?cat=c0000000a'],
    ['search', '/list?q=' + encodeURIComponent('등불')], ['game-filter', '/?game=' + encodeURIComponent('별의 잔향')],
    ...ids.map((id, i) => [`post${i}`, '/post?id=' + id]),
    ['about', '/about'], ['login', '/login'], ['notfound', '/nope'], ['missing-post', '/post?id=9999'],
  ];
  const adminOnly = [
    ['write-new', '/write'], ['write-game', '/write?cat=game'], ['write-novel', '/write?cat=c0000000a'], ...ids.map((id, i) => [`write${i}`, '/write?id=' + id]),
    ['home-edit', '/home/edit'], ['about-edit', '/about/edit'], ['settings', '/settings'], ['settings-errors', '/settings/errors'],
    ['series-edit', '/series/edit?cat=c0000000a&series=' + encodeURIComponent('은빛 도서관')],
  ];
  const save = (name, s) => fs.writeFileSync(path.join(out, name), normalize(s));
  for (const [n, u] of pages) {
    const rv = await V.request.get(B + u, { maxRedirects: 0 });
    save(`v-${n}.html`, `${rv.status()}\n${await rv.text()}`);
    const ra = await A.request.get(B + u, { maxRedirects: 0 });
    save(`a-${n}.html`, `${ra.status()}\n${await ra.text()}`);
  }
  for (const [n, u] of adminOnly) {
    const ra = await A.request.get(B + u, { maxRedirects: 0 });
    save(`a-${n}.html`, `${ra.status()}\n${await ra.text()}`);
  }

  const shots = [['v', V, '/'], ['v', V, '/list'], ['v', V, '/post?id=' + ids[0]], ['v', V, '/post?id=' + ids[2]], ['v', V, '/post?id=' + ids[4]], ['v', V, '/about'],
    ['a', A, '/settings'], ['a', A, '/post?id=' + ids[2]]];
  const tag = (u) => u.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'root';
  for (const scheme of ['light', 'dark']) {
    for (const [w, h, sz] of [[1300, 900, 'pc'], [390, 844, 'mobile']]) {
      for (const [who, p, u] of shots) {
        await p.emulateMedia({ colorScheme: scheme });
        await p.setViewportSize({ width: w, height: h });
        await p.goto(B + u, { waitUntil: 'networkidle' });
        await p.evaluate(() => document.fonts.ready);
        await p.screenshot({ path: path.join(out, `${who}-${tag(u)}-${sz}-${scheme}.png`), fullPage: true, animations: 'disabled' });
      }
    }
  }
  await br.close();
  console.log(`${fs.readdirSync(out).length}개 저장: ${out}`);
  stop();
  process.exit(0);
}

const [a1, a2, a3] = process.argv.slice(2);
if (a1 === '--diff') diff(a2, a3); else if (a1) snap(path.resolve(a1)); else { console.log('사용법: node snapshot.cjs <폴더> | --diff <폴더A> <폴더B>'); process.exit(1); }
