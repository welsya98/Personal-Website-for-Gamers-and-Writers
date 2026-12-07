// 릴리스 서명하기 (제작자 PC 에서, 릴리스마다)
// 사용: node tools/sign-release.mjs <update.json 경로> [비밀 열쇠 경로] [--allow-old-commit] [--check-only] [--skip-worker-hash] [--no-rebuild]
//   비밀 열쇠 기본 경로: 내 사용자 폴더의 site-release-key.pem
// 결과: update.json 옆에 update.json.sig 파일이 생김 → GitHub 의 초안 릴리스에 올리면 됨
//
// 서명하기 전에 이 PC 에서 직접 확인함 (GitHub 계정이나 Actions 가 털려 가짜 파일이 초안에 올라와도 서명하지 않게):
//   0. 정식 저장소의 릴리스인지, 그 커밋이 main 의 최신 커밋인지 보여 주고 제작자가 직접 확인 (y/N)
//      main 의 최신 커밋이 아니면 서명하지 않음 (일부러 예전 커밋으로 릴리스할 때만 --allow-old-commit)
//      커밋 메시지 등 밖에서 온 글자는 터미널 제어 문자를 지운 뒤 보여 줌 (경고를 가리거나 가짜 ✓ 줄을 그리지 못하게)
//      (저장소에 악성 커밋이 먼저 올라온 경우는 다시 만들어 봐도 똑같으므로, 커밋을 사람이 확인하는 게 마지막 방어선)
//   1. update.json 에 적힌 커밋의 소스를 GitHub 에서 받아
//   2. 서버 코드를 이 PC 에서 다시 묶어(wrangler) 지문이 update.json 과 같은지
//   3. 정적 파일(지문·Cloudflare 구분값)·캐시 규칙·호환 날짜가 그 커밋의 파일과 같은지
// 인터넷 연결과 1~3분이 필요함.
//   --check-only: 확인만 하고 서명하지 않음 (비밀 열쇠가 필요 없음 → 열쇠가 없는 다른 PC 에서 확인해 볼 때)
//   --skip-worker-hash: 2번(서버 코드 지문 비교)만 건너뜀. 이 PC(Windows 등)에서만 묶은 결과가 다르게 나오고 그 이유를 확인한 경우에만
//   --no-rebuild: 1~3번을 모두 건너뜀 (버전·캐시 규칙·호환 날짜도 확인하지 않음). 쓰지 말 것
//
// 서명 열쇠가 있는 PC 이므로, 받은 커밋 안의 코드·도구는 실행하지 않음:
//   - 서버 코드는 이 tools 폴더에 고정해 둔 wrangler 로 묶음 (커밋의 package-lock.json·node_modules 는 쓰지 않음).
//     처음 실행할 때(또는 tools/package-lock.json 이 바뀌었을 때) 이 폴더에 한 번 설치함 (설치 스크립트는 돌리지 않음)
//   - 받은 커밋에서 필요한 일반 파일(site/src, site/public)만 새 빈 폴더로 복사해 그 폴더에서 묶음.
//     그 폴더들(site, site/src, site/public)과 wrangler.toml 에 바로가기(심볼릭 링크)가 하나라도 있으면 서명하지 않음
//     (바로가기를 따라가 PC 의 다른 파일을 덮어쓰거나 지우지 않게. 커밋의 다른 곳은 복사하지 않으므로 상관없음)
//   - 커밋의 설정 파일(wrangler.toml)은 그대로 쓰지 않음: 거기서 시작 파일·호환 날짜만 읽어, 이 도구가 최소 설정 파일을 새로 만들어 묶음
//     → 커밋에 묶기 전에 명령을 실행하는 설정(build)이 어떤 모양으로 들어 있어도 쓰이지 않고, 다른 설정 파일(.env 등)도 복사되지 않음
//     (커밋의 설정에 묶음 결과를 바꾸는 다른 값(compatibility_flags 등)이 있으면 지문이 달라져 서명하지 않음 — 안전한 쪽으로 멈춤.
//      그런 설정을 쓰게 되면 이 도구도 함께 고쳐야 함)
//   자세한 규칙은 sign-config.mjs
//   - 비밀 열쇠는 확인이 모두 끝난 뒤, 서명하기 직전에 읽음
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline/promises';
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareBuildDir, safeText, commitInMain, cutWidth, compareBuild, manifestShape, assetIgnore, listAssets, assetExt, unknownFlags } from './sign-config.mjs';

const args = process.argv.slice(2);
const noRebuild = args.includes('--no-rebuild');
const skipWorker = args.includes('--skip-worker-hash');
const checkOnly = args.includes('--check-only');
const allowOld = args.includes('--allow-old-commit');
const [manifestPath, keyArg] = args.filter((a) => !a.startsWith('--'));
let workDir = null; // 확인용 임시 폴더 (서명하지 않고 멈출 때도 지움)
const fail = (msg) => {
  console.error('\n' + safeText(msg, true));
  if (workDir) { try { rmSync(workDir, { recursive: true, force: true }); } catch { /* 지우지 못해도 결과는 같음 */ } }
  process.exit(1);
};
const say = (msg) => console.log(safeText(msg, true));
const NET_HINT = '\n(회사·학교처럼 프록시를 거치는 곳이면 NODE_USE_ENV_PROXY=1 을 설정한 뒤 다시 실행해 보세요)';
if (!manifestPath) fail('사용법: node tools/sign-release.mjs <update.json 경로> [비밀 열쇠 경로]');
{ const bad = unknownFlags(args); if (bad.length) fail(`모르는 선택지입니다: ${bad.join(' ')}\n쓸 수 있는 선택지: --check-only, --allow-old-commit, --skip-worker-hash, --no-rebuild`); }

const mPath = resolve(manifestPath);
if (!existsSync(mPath)) fail(`update.json 을 찾지 못했습니다: ${mPath}\n초안 릴리스에서 내려받은 위치(보통 다운로드 폴더)를 확인하세요.`);
if (checkOnly && (noRebuild || skipWorker)) fail('--check-only 는 확인을 건너뛰는 선택지(--no-rebuild·--skip-worker-hash)와 같이 쓸 수 없습니다.');
const keyPath = resolve(keyArg || join(homedir(), 'site-release-key.pem'));
if (!checkOnly && !existsSync(keyPath)) {
  fail(`비밀 열쇠 파일을 찾지 못했습니다: ${keyPath}\n열쇠를 만들 때 저장한 경로를 명령 끝에 붙여 주세요. 예)\n  node tools/sign-release.mjs "${manifestPath}" "D:\\어딘가\\site-release-key.pem"`);
}
const data = readFileSync(mPath);
let manifest;
try { manifest = JSON.parse(data.toString('utf8')); } catch { fail('update.json 을 읽지 못했습니다. 릴리스에서 받은 파일이 맞는지 확인하세요.'); }
{ const bad = manifestShape(manifest); if (bad) fail(`❌ 서명하지 않았습니다: update.json 의 ${bad} 릴리스에서 받은 파일이 맞는지 확인하세요.`); }

// 이 도구가 서명해도 되는 저장소 (site/src/version.js 의 RELEASE_REPO 와 같아야 함)
const REPO = 'welsya98/Personal-Website-for-Gamers-and-Writers';
const sha = (b) => createHash('sha256').update(b).digest('hex');
const runOpts = (cwd) => ({ cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
const run = (cmd, cwd) => execSync(cmd, runOpts(cwd)); // (고정된 명령만: npm 은 Windows 에서 셸을 거쳐야 실행됨)
const runFile = (file, args, cwd) => execFileSync(file, args, runOpts(cwd)); // 경로가 들어가는 명령은 셸을 거치지 않고

// 이 스크립트가 있는 tools 폴더 (고정해 둔 wrangler·hash-wasm 을 여기에 설치해 씀)
const TOOLS = dirname(fileURLToPath(import.meta.url));

/** tools 폴더에 고정해 둔 wrangler 의 실행 파일. 없거나 package-lock.json 이 바뀌었으면 이 폴더에 설치 (설치 스크립트는 돌리지 않음) */
function toolsWrangler() {
  const bin = join(TOOLS, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  // tools/package-lock.json 이 바뀌면(wrangler 말고 다른 도구 버전만 바뀌어도) 다시 설치: 설치할 때 그 파일의 지문을 적어 둠
  const lock = readFileSync(join(TOOLS, 'package-lock.json'));
  const mark = join(TOOLS, 'node_modules', '.site-tools-lock');
  const want = sha(lock);
  const have = existsSync(bin) && existsSync(join(TOOLS, 'node_modules', 'hash-wasm', 'package.json')) && existsSync(mark) ? readFileSync(mark, 'utf8').trim() : '';
  if (have !== want) {
    let ver = '?';
    try { ver = JSON.parse(lock.toString('utf8')).packages['node_modules/wrangler'].version; } catch { fail('tools/package-lock.json 을 읽지 못했습니다. tools 폴더를 새로 받아 주세요.'); }
    console.log(`      (처음 한 번: 이 tools 폴더에 wrangler ${ver} 등 도구 설치 중…)`);
    try { run('npm ci --ignore-scripts --no-audit --no-fund', TOOLS); } catch (e) { fail(`도구를 설치하지 못했습니다 (tools 폴더에서 npm ci).\n${String(e.stderr || e.message).slice(-1500)}`); }
    writeFileSync(mark, want + '\n');
  }
  return bin;
}

/** 커밋의 필요한 일반 파일만 새 폴더로 복사하고 묶을 때 쓸 최소 설정 파일을 만듦. 위험한 항목이 있으면 서명하지 않음 (자세한 규칙은 sign-config.mjs) */
function prepareBuild(top, dest) {
  try { return prepareBuildDir(top, dest); } catch (e) {
    fail(`❌ 서명하지 않았습니다: ${e.message}\n(커밋 안의 명령·설정이 이 PC 에서 실행되거나 다른 파일을 건드릴 수 있어 거부합니다. 일부러 넣은 것이 아니라면 저장소를 확인하세요)`);
  }
}

// 0. 저장소·커밋 확인 (제작자가 직접)
if (manifest.repo !== REPO) fail(`❌ 서명하지 않았습니다: 다른 저장소(${manifest.repo})의 릴리스입니다.`);
if (!/^[0-9a-f]{40}$/.test(manifest.commit || '')) fail('❌ 서명하지 않았습니다: update.json 의 커밋 정보가 올바르지 않습니다.');
if (!/^\d+\.\d+\.\d+$/.test(manifest.version || '')) fail('❌ 서명하지 않았습니다: update.json 의 버전 정보가 올바르지 않습니다.');
{
  const gh = async (path) => {
    // (연결 자체가 안 되면 fetch 가 오류를 던짐: 프록시를 거쳐야 하는 곳에서 흔함 → 같은 안내로)
    const r = await fetch(`https://api.github.com/repos/${REPO}/${path}`, { headers: { 'User-Agent': 'site-sign-release', Accept: 'application/vnd.github+json' } })
      .catch((e) => fail(`GitHub 에 연결하지 못했습니다 (${e?.cause?.code || e?.message || e}). 인터넷 연결을 확인하고 잠시 후 다시 시도하세요.${NET_HINT}`));
    if (!r.ok) fail(`GitHub 에서 커밋 정보를 받지 못했습니다 (응답 ${r.status}). 인터넷 연결을 확인하고 잠시 후 다시 시도하세요.${NET_HINT}`);
    return r.json();
  };
  // main "브랜치"의 최신 커밋을 먼저 받고, 그 커밋 번호로 비교 (같은 이름의 태그 main 이 있어도 헷갈리지 않게)
  const branch = await gh('branches/main');
  const head = { sha: String(branch?.commit?.sha || '') };
  if (!/^[0-9a-f]{40}$/.test(head.sha)) fail('GitHub 에서 main 브랜치 정보를 받지 못했습니다. 잠시 후 다시 시도하세요.');
  const [c, cmp] = [await gh(`commits/${manifest.commit}`), await gh(`compare/${manifest.commit}...${head.sha}`)];
  const isHead = head.sha === manifest.commit;
  // main 의 기록에 들어 있는 커밋인지 (GitHub 은 이 저장소를 복사해 간 다른 저장소(포크)의 커밋도 같은 주소로 보여 줄 수 있음)
  // compare/<커밋>...main 의 status 는 "main 이 그 커밋보다 어떤가": 같으면 identical, main 이 그 커밋을 포함하고 더 나아갔으면 ahead.
  // behind(그 커밋이 main 보다 앞섬 = main 에 없음)·diverged(갈라짐)는 거부
  if (!commitInMain(cmp)) {
    fail(`❌ 서명하지 않았습니다: 이 릴리스의 커밋(${manifest.commit.slice(0, 7)})이 main 의 기록에 없습니다.`);
  }
  if (!isHead && !allowOld) {
    fail(`❌ 서명하지 않았습니다: 이 릴리스의 커밋(${manifest.commit.slice(0, 7)})이 main 의 최신 커밋(${String(head.sha).slice(0, 7)})이 아닙니다.\n` +
      '릴리스를 만든 뒤 main 에 커밋이 더 올라갔다면 릴리스를 다시 만드세요. 일부러 예전 커밋으로 릴리스하는 경우에만 명령 끝에 --allow-old-commit 을 붙이세요.');
  }
  say(`\n이번 릴리스: 버전 ${manifest.version}`);
  // 이름도 공백을 하나로 줄여서 (긴 공백으로 줄을 넘겨 가짜 ✓ 줄처럼 보이게 하지 못하게)
  const who = (p) => cutWidth(safeText(`${p?.name || '?'} <${p?.email || '?'}>`).replace(/\s+/g, ' '), 60);
  say(`  커밋   ${manifest.commit.slice(0, 7)}  (${safeText(String(c.commit?.committer?.date || '').replace('T', ' ').slice(0, 16))})`);
  say(`  작성자   ${who(c.commit?.author)}`);
  say(`  올린 사람 ${who(c.commit?.committer)}`);
  say('  (작성자·올린 사람은 커밋에 적힌 이름이라 누구나 꾸밀 수 있음: 참고만)');
  // 메시지는 첫 줄만, 공백을 하나로 줄여서 (긴 공백으로 줄을 넘겨 가짜 ✓ 줄처럼 보이게 하지 못하게)
  say(`  메시지 ${cutWidth(safeText(String(c.commit?.message || '').split('\n')[0]).replace(/\s+/g, ' '), 60)}`);
  say(isHead ? '  ✓ main 의 최신 커밋입니다.' : `  ⚠️ main 의 최신 커밋이 아닙니다 (main 최신: ${String(head.sha).slice(0, 7)}). --allow-old-commit 으로 일부러 허용했습니다.`);
  say('  내가 올린(또는 올리라고 한) 커밋이 맞는지, 저장소의 커밋 기록에서 확인하세요.');
  // 물음: 한 줄씩 받아 답으로 씀 (입력이 끊기면 "아니요"로 봄 — 답을 못 받은 채 넘어가지 않게)
  const rl = createInterface({ input: process.stdin });
  const got = []; let waiting = null; let ended = false;
  rl.on('line', (l) => { if (waiting) { const w = waiting; waiting = null; w(l); } else got.push(l); });
  rl.on('close', () => { ended = true; if (waiting) { const w = waiting; waiting = null; w(''); } });
  const ask = async (q) => {
    // 물음이 뜨기 전에 미리 친 답은 쓰지 않음(물음을 보고 답하게): 입력 통로에 쌓여 있던 줄이 들어올 틈을 잠깐 준 뒤 버림
    await new Promise((res) => setTimeout(res, 200));
    got.length = 0;
    process.stdout.write(q);
    const a = got.length ? got.shift() : ended ? '' : await new Promise((res) => { waiting = res; });
    return String(a).trim().toLowerCase();
  };
  const ans = await ask('\n이 커밋으로 만든 릴리스가 맞습니까? (y/N) ');
  if (ans !== 'y' && ans !== 'yes') { rl.close(); fail('서명하지 않았습니다.'); }
  // 서버 코드 비교를 건너뛰는 선택지는 한 번 더 확인 (초안의 worker.js 가 바꿔치기됐을 때 나는 오류가 바로 "서버 코드가 다릅니다"이므로)
  if (skipWorker && !noRebuild) {
    say('\n⚠️ --skip-worker-hash: 초안의 worker.js 가 이 커밋으로 만든 것인지 확인하지 않고 서명합니다.');
    say('   다른 PC(리눅스·WSL 등)에서 --check-only 로(열쇠 없이) 확인이 통과하는 것을 직접 본 경우에만 계속하세요.');
    const ans2 = await ask('서버 코드 비교 없이 서명할까요? (y/N) ');
    if (ans2 !== 'y' && ans2 !== 'yes') { rl.close(); fail('서명하지 않았습니다.'); }
  }
  rl.close();
}

if (noRebuild) {
  console.log('⚠️ --no-rebuild: 소스를 받아 확인하는 단계를 모두 건너뜁니다 (서버 코드·정적 파일·캐시 규칙·호환 날짜·버전 모두 확인하지 않음).');
} else {
  console.log(`버전 ${manifest.version} (커밋 ${String(manifest.commit).slice(0, 7)}) 의 파일을 이 PC 에서 직접 확인합니다. 1~3분 걸립니다.`);
  const work = mkdtempSync(join(tmpdir(), 'site-sign-'));
  workDir = work;
  try {
    // 1. 그 커밋의 소스 받기
    console.log('  1/3 GitHub 에서 소스 받는 중…');
    const res = await fetch(`https://codeload.github.com/${manifest.repo}/tar.gz/${manifest.commit}`)
      .catch((e) => fail(`소스를 받지 못했습니다 (${e?.cause?.code || e?.message || e}). 인터넷 연결을 확인하세요.${NET_HINT}`));
    if (!res.ok) fail(`소스를 받지 못했습니다 (응답 ${res.status}). 인터넷 연결을 확인하세요.${NET_HINT}`);
    writeFileSync(join(work, 'src.tar.gz'), Buffer.from(await res.arrayBuffer()));
    try { runFile('tar', ['-xzf', 'src.tar.gz'], work); } catch (e) { fail(`❌ 서명하지 않았습니다: 받은 소스를 풀지 못했습니다.\n${String(e.stderr || e.message).slice(-800)}`); }
    const tops = readdirSync(work).filter((n) => n !== 'src.tar.gz' && lstatSync(join(work, n)).isDirectory());
    if (tops.length !== 1) fail('❌ 서명하지 않았습니다: 받은 소스의 모양이 예상과 다릅니다.');
    // 2. 서버 코드 다시 묶기 (필요한 파일만 새 폴더로 복사해, 이 tools 폴더에 고정해 둔 wrangler 로. 커밋의 도구는 쓰지 않음)
    const site = join(work, 'build');
    const { config, compat } = prepareBuild(join(work, tops[0]), site);
    const wrangler = toolsWrangler(); // (지문 비교를 건너뛰어도 정적 파일 구분값 계산에 쓰는 도구는 설치)
    let mine = manifest.worker.sha256;
    if (skipWorker) {
      console.log('  2/3 ⚠️ --skip-worker-hash: 서버 코드 지문 비교를 건너뜁니다 (정적 파일·캐시 규칙·호환 날짜·버전은 확인).');
    } else {
      console.log('  2/3 서버 코드를 다시 묶는 중… (wrangler)');
      try {
        runFile(process.execPath, [wrangler, 'deploy', '--dry-run', '--config', config, '--outdir', join(work, 'bundle')], site);
      } catch (e) {
        fail(`서버 코드를 묶지 못했습니다.\n${String(e.stderr || e.message).slice(-1500)}`);
      }
      mine = sha(readFileSync(join(work, 'bundle', 'worker.js')));
    }
    // 3. 정적 파일·캐시 규칙·호환 날짜
    console.log('  3/3 정적 파일 확인 중…');
    const pub = join(site, 'public');
    if (!existsSync(join(pub, '.assetsignore'))) fail('❌ 서명하지 않았습니다: 커밋에 site/public/.assetsignore 가 없습니다.');
    const ai = assetIgnore(readFileSync(join(pub, '.assetsignore'), 'utf8'));
    if (ai.bad.length) fail(`❌ 서명하지 않았습니다: 커밋의 site/public/.assetsignore 에 패턴이나 줄 앞 공백이 있습니다 (이름만 가능): ${ai.bad.join(', ')}`);
    // Cloudflare 구분값(cf)은 wrangler 와 같은 방식(BLAKE3(base64 내용 + 확장자) 앞 32자리)인지도 확인 — 다른 파일의 구분값을 적어 바꿔치기하지 못하게
    // (구분값이 없는 예전 update.json 이면 건너뜀)
    const withCf = manifest.assets.some((a) => a.cf !== undefined);
    const blake3 = withCf ? createRequire(join(TOOLS, 'package.json'))('hash-wasm').blake3 : null; // 이 tools 폴더의 것
    const files = new Map();
    let assetFiles;
    try { assetFiles = listAssets(pub, ai.names); } catch (e) { fail(`❌ 서명하지 않았습니다: ${e.message}`); }
    for (const p of assetFiles) {
      const b = readFileSync(p);
      const path = '/' + relative(pub, p).split(sep).join('/');
      files.set(path, { size: b.length, sha: sha(b), cf: withCf ? (await blake3(b.toString('base64') + assetExt(path))).slice(0, 32) : undefined });
    }
    const headers = existsSync(join(pub, '_headers')) ? readFileSync(join(pub, '_headers'), 'utf8') : '';
    const why = compareBuild({ manifest, worker: mine, files, headers, compat, versionJs: readFileSync(join(site, 'src', 'version.js'), 'utf8') });
    if (why) {
      fail(`❌ 서명하지 않았습니다: ${why}` + (why.startsWith('서버 코드') ? '\n초안의 worker.js 가 저장소 코드로 만든 것이 아닐 수 있습니다. 초안을 지우고 Actions 기록을 확인하세요.\n' +
        '(이 PC 에서만 결과가 다르게 나오는 것 같으면, 먼저 다른 PC(리눅스·WSL 등)에서 --check-only 를 붙여(열쇠 없이) 확인해 보세요. 자세한 것은 tools/RELEASE.md)' : ''));
    }
    say(skipWorker ? `  ✓ 정적 파일 ${manifest.assets.length}개(지문·구분값)·캐시 규칙·호환 날짜·버전 일치 (⚠️ 서버 코드는 비교하지 않음)`
      : `  ✓ 서버 코드·정적 파일 ${manifest.assets.length}개(지문·구분값)·캐시 규칙·호환 날짜 모두 일치`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (checkOnly) {
  say(`\n--check-only: 버전 ${manifest.version} (커밋 ${String(manifest.commit).slice(0, 7)}) 의 확인을 모두 통과했습니다. 서명은 하지 않았습니다.`);
  process.exit(0);
}
// 비밀 열쇠는 확인이 모두 끝난 뒤에 읽음
let privateKey;
try { privateKey = createPrivateKey(readFileSync(keyPath)); } catch { fail(`비밀 열쇠 파일을 읽지 못했습니다: ${keyPath}\n열쇠를 만들 때 생긴 site-release-key.pem 파일이 맞는지 확인하세요.`); }
const sig = sign(null, data, privateKey);
if (!verify(null, data, createPublicKey(privateKey), sig)) fail('서명 확인에 실패했습니다.');
const out = mPath + '.sig';
writeFileSync(out, sig.toString('base64') + '\n');
const pubKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(-32);
say(`\n버전 ${manifest.version} (커밋 ${String(manifest.commit).slice(0, 7)}) 에 서명했습니다: ${out}`);
if (noRebuild) say('⚠️ --no-rebuild: 아무것도 확인하지 않고 서명했습니다.');
else if (skipWorker) say('⚠️ --skip-worker-hash: 서버 코드(worker.js)는 비교하지 않고 서명했습니다.');
console.log(`이 서명을 확인할 공개 열쇠: ${Buffer.from(pubKey).toString('base64')}`);
console.log('site/src/version.js 의 RELEASE_PUBLIC_KEY 와 같은지 확인하세요.');
