// 릴리스 서명하기 (제작자 PC 에서, 릴리스마다)
// 사용: node tools/sign-release.mjs <update.json 경로> [비밀 열쇠 경로] [--no-rebuild]
//   비밀 열쇠 기본 경로: 내 사용자 폴더의 site-release-key.pem
// 결과: update.json 옆에 update.json.sig 파일이 생김 → GitHub 의 초안 릴리스에 올리면 됨
//
// 서명하기 전에 이 PC 에서 직접 확인함 (GitHub 계정이나 Actions 가 털려 가짜 파일이 초안에 올라와도 서명하지 않게):
//   1. update.json 에 적힌 커밋의 소스를 GitHub 에서 받아
//   2. 서버 코드를 이 PC 에서 다시 묶어(wrangler) 지문이 update.json 과 같은지
//   3. 정적 파일·캐시 규칙·호환 날짜가 그 커밋의 파일과 같은지
// 인터넷 연결과 1~3분이 필요함. 확인을 건너뛰려면 --no-rebuild (권장하지 않음)
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';

const args = process.argv.slice(2);
const noRebuild = args.includes('--no-rebuild');
const [manifestPath, keyArg] = args.filter((a) => !a.startsWith('--'));
const fail = (msg) => { console.error('\n' + msg); process.exit(1); };
if (!manifestPath) fail('사용법: node tools/sign-release.mjs <update.json 경로> [비밀 열쇠 경로]');

const mPath = resolve(manifestPath);
if (!existsSync(mPath)) fail(`update.json 을 찾지 못했습니다: ${mPath}\n초안 릴리스에서 내려받은 위치(보통 다운로드 폴더)를 확인하세요.`);
const keyPath = resolve(keyArg || join(homedir(), 'site-release-key.pem'));
if (!existsSync(keyPath)) {
  fail(`비밀 열쇠 파일을 찾지 못했습니다: ${keyPath}\n열쇠를 만들 때 저장한 경로를 명령 끝에 붙여 주세요. 예)\n  node tools/sign-release.mjs "${manifestPath}" "D:\\어딘가\\site-release-key.pem"`);
}
const data = readFileSync(mPath);
let manifest;
try { manifest = JSON.parse(data.toString('utf8')); } catch { fail('update.json 을 읽지 못했습니다. 릴리스에서 받은 파일이 맞는지 확인하세요.'); }
let privateKey;
try { privateKey = createPrivateKey(readFileSync(keyPath)); } catch { fail(`비밀 열쇠 파일을 읽지 못했습니다: ${keyPath}\n열쇠를 만들 때 생긴 site-release-key.pem 파일이 맞는지 확인하세요.`); }

const sha = (b) => createHash('sha256').update(b).digest('hex');
const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });

if (noRebuild) {
  console.log('⚠️ --no-rebuild: 서버 코드를 다시 만들어 확인하지 않고 서명합니다.');
} else {
  console.log(`버전 ${manifest.version} (커밋 ${String(manifest.commit).slice(0, 7)}) 의 파일을 이 PC 에서 직접 확인합니다. 1~3분 걸립니다.`);
  if (!/^[0-9a-f]{40}$/.test(manifest.commit || '') || !/^[\w.-]+\/[\w.-]+$/.test(manifest.repo || '')) fail('update.json 의 커밋·저장소 정보가 올바르지 않습니다.');
  const work = mkdtempSync(join(tmpdir(), 'site-sign-'));
  try {
    // 1. 그 커밋의 소스 받기
    console.log('  1/3 GitHub 에서 소스 받는 중…');
    const res = await fetch(`https://codeload.github.com/${manifest.repo}/tar.gz/${manifest.commit}`);
    if (!res.ok) fail(`소스를 받지 못했습니다 (응답 ${res.status}). 인터넷 연결을 확인하세요.`);
    writeFileSync(join(work, 'src.tar.gz'), Buffer.from(await res.arrayBuffer()));
    run('tar -xzf src.tar.gz', work);
    const top = readdirSync(work).find((n) => n !== 'src.tar.gz' && statSync(join(work, n)).isDirectory());
    const site = join(work, top, 'site');
    // 2. 서버 코드 다시 묶기 (package-lock.json 에 적힌 같은 도구 버전으로)
    console.log('  2/3 서버 코드를 다시 묶는 중… (npm ci · wrangler)');
    try {
      run('npm ci --no-audit --no-fund', site);
      run(`npx wrangler deploy --dry-run --outdir "${join(work, 'bundle')}"`, site);
    } catch (e) {
      fail(`서버 코드를 묶지 못했습니다.\n${String(e.stderr || e.message).slice(-1500)}`);
    }
    const mine = sha(readFileSync(join(work, 'bundle', 'worker.js')));
    if (mine !== manifest.worker.sha256) {
      fail(`❌ 서명하지 않았습니다: 서버 코드가 다릅니다.\n  update.json: ${manifest.worker.sha256}\n  이 PC 에서 만든 것: ${mine}\n` +
        '초안의 worker.js 가 저장소 코드로 만든 것이 아닐 수 있습니다. 초안을 지우고 Actions 기록을 확인하세요.\n' +
        '(Windows 에서만 결과가 다르게 나오는 경우라면, 그 이유를 확인한 뒤에만 --no-rebuild 를 쓰세요)');
    }
    // 3. 정적 파일·캐시 규칙·호환 날짜
    console.log('  3/3 정적 파일 확인 중…');
    const pub = join(site, 'public');
    const ignore = new Set(readFileSync(join(pub, '.assetsignore'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
    const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : ignore.has(n) ? [] : [join(d, n)]));
    const files = new Map(walk(pub).map((p) => ['/' + relative(pub, p).split(sep).join('/'), sha(readFileSync(p))]));
    const bad = manifest.assets.filter((a) => files.get(a.path) !== a.sha256).map((a) => a.path);
    if (bad.length || files.size !== manifest.assets.length) fail(`❌ 서명하지 않았습니다: 정적 파일 목록이 커밋의 파일과 다릅니다. ${bad.slice(0, 5).join(', ')}`);
    const headers = existsSync(join(pub, '_headers')) ? readFileSync(join(pub, '_headers'), 'utf8') : '';
    if (headers !== (manifest.headers || '')) fail('❌ 서명하지 않았습니다: 캐시 규칙(_headers)이 커밋의 파일과 다릅니다.');
    const compat = (/^compatibility_date\s*=\s*"([^"]+)"/m.exec(readFileSync(join(site, 'wrangler.toml'), 'utf8')) || [])[1];
    if (compat !== manifest.compatibility_date) fail('❌ 서명하지 않았습니다: 호환 날짜가 커밋의 wrangler.toml 과 다릅니다.');
    const ver = (/VERSION = '([^']+)'/.exec(readFileSync(join(site, 'src', 'version.js'), 'utf8')) || [])[1];
    if (ver !== manifest.version) fail(`❌ 서명하지 않았습니다: 커밋의 version.js(${ver})와 update.json 의 버전(${manifest.version})이 다릅니다.`);
    console.log(`  ✓ 서버 코드·정적 파일 ${manifest.assets.length}개·캐시 규칙·호환 날짜 모두 일치`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const sig = sign(null, data, privateKey);
if (!verify(null, data, createPublicKey(privateKey), sig)) fail('서명 확인에 실패했습니다.');
const out = mPath + '.sig';
writeFileSync(out, sig.toString('base64') + '\n');
const pubKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(-32);
console.log(`\n버전 ${manifest.version} (커밋 ${String(manifest.commit).slice(0, 7)}) 에 서명했습니다: ${out}`);
console.log(`이 서명을 확인할 공개 열쇠: ${Buffer.from(pubKey).toString('base64')}`);
console.log('site/src/version.js 의 RELEASE_PUBLIC_KEY 와 같은지 확인하세요.');
