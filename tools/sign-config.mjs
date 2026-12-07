// 서명 도구(sign-release.mjs)가 커밋을 다시 묶기 전에 쓰는 준비 (따로 떼어 둔 것은 자동 시험에서 확인하려고)
// 서명 열쇠가 있는 PC 에서 커밋 안의 내용이 명령으로 실행되거나 PC 의 다른 파일을 건드리지 않게:
//   - 받은 커밋을 그대로 쓰지 않음: 묶는 데 필요한 일반 파일(site/src, site/public)만 새 빈 폴더로 복사해 그 폴더에서 묶음
//     → 커밋의 다른 설정 파일(wrangler.json·.env·.dev.vars·package.json 등)은 복사되지 않으므로 쓰일 일이 없음
//   - 바로가기(심볼릭 링크·정션)나 일반 파일이 아닌 것이 하나라도 있으면 거부
//     (바로가기를 따라가 PC 의 다른 파일을 덮어쓰거나, wrangler 의 임시 폴더 청소가 다른 폴더를 지우지 않게)
//   - 복사·설정 파일 쓰기는 모두 "이미 있으면 실패" 방식 → 무엇이 어떻게 들어 있어도 기존 파일을 덮어쓰지 않음
//   - 커밋의 wrangler.toml 은 그대로 쓰지 않음: 시작 파일(main)·호환 날짜만 정해 둔 모양으로 읽어, 최소 설정 파일을 새로 만듦
//     → 묶기 전에 명령을 실행하는 설정(build)이 어떤 모양(따옴표·점 이름 등)으로 들어 있어도 쓰이지 않음.
//     주의: 커밋의 설정 중 묶음 결과를 바꾸는 값은 지문이 달라져 서명하지 않지만(안전한 쪽으로 멈춤), 묶음은 그대로이고
//       실행 방식만 바꾸는 값(일부 compatibility_flags, [assets] 의 run_worker_first 등)은 알아채지 못함.
//       업데이트 버튼은 그런 값을 보내지 않으므로, 그런 설정을 쓰게 되면 업데이트 기능(updater.js)과 이 도구를 함께 고쳐야 함
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export const BUILD_CONFIG = '.sign-wrangler.toml';

const reject = (msg) => { throw new Error(msg); };

/** 바로가기가 아닌 진짜 폴더인지 */
function realDir(p, name) {
  let st;
  try { st = lstatSync(p); } catch { reject(`커밋에 ${name} 폴더가 없습니다.`); }
  if (!st.isDirectory()) reject(`커밋의 ${name} 가 일반 폴더가 아닙니다 (바로가기 등).`);
}

/** 바로가기가 아닌 일반 파일의 내용 */
function realFile(p, name) {
  let st;
  try { st = lstatSync(p); } catch { reject(`커밋에 ${name} 파일이 없습니다.`); }
  if (!st.isFile()) reject(`커밋의 ${name} 가 일반 파일이 아닙니다 (바로가기 등).`);
  return readFileSync(p);
}

/** 폴더를 통째로 새 위치에 복사. 일반 파일·폴더만 허용하고, 이미 있는 것은 덮어쓰지 않음 */
function copyTree(from, to, name) {
  mkdirSync(to); // 이미 있으면 실패
  for (const n of readdirSync(from)) {
    const a = join(from, n), b = join(to, n), st = lstatSync(a);
    if (st.isDirectory()) copyTree(a, b, `${name}/${n}`);
    else if (st.isFile()) copyFileSync(a, b, constants.COPYFILE_EXCL);
    else reject(`커밋에 일반 파일이 아닌 항목(바로가기 등)이 있습니다: ${name}/${n}`);
  }
}

/**
 * top: 받은 커밋을 푼 폴더, dest: 아직 없는 새 폴더 경로.
 * dest 에 src·public 복사본과 최소 설정 파일을 만들고 { config, compat } 를 돌려줌. 거부할 때는 이유를 담은 Error
 */
export function prepareBuildDir(top, dest) {
  realDir(top, '최상위');
  const site = join(top, 'site');
  realDir(site, 'site');
  const toml = realFile(join(site, 'wrangler.toml'), 'site/wrangler.toml').toString('utf8');
  const main = (/^main\s*=\s*"([^"]+)"/m.exec(toml) || [])[1] || '';
  const compat = (/^compatibility_date\s*=\s*"([^"]+)"/m.exec(toml) || [])[1] || '';
  if (!/^src\/[\w-]+(\/[\w-]+)*\.js$/.test(main)) reject(`커밋의 wrangler.toml 의 시작 파일(main = "${main}")이 예상한 모양이 아닙니다.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(compat)) reject('커밋의 wrangler.toml 의 호환 날짜가 예상한 모양이 아닙니다.');
  realDir(join(site, 'src'), 'site/src');
  realDir(join(site, 'public'), 'site/public');
  mkdirSync(dest); // 이미 있으면 실패
  copyTree(join(site, 'src'), join(dest, 'src'), 'site/src');
  copyTree(join(site, 'public'), join(dest, 'public'), 'site/public');
  writeFileSync(join(dest, BUILD_CONFIG), `name = "site"\nmain = "${main}"\ncompatibility_date = "${compat}"\n\n[assets]\ndirectory = "./public"\n`, { flag: 'wx' });
  return { config: BUILD_CONFIG, compat };
}

/** 화면에 찍기 전에 터미널 제어 문자·글자 방향을 바꾸는 문자·자리만 차지하는 보이지 않는 문자(한글 채움 문자 등)를 ? 로 바꿈 (줄바꿈은 keepNewline 일 때만 남김) */
export function safeText(s, keepNewline = false) {
  const re = keepNewline
    ? /[\x00-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\u2800\u3164\ufeff\uffa0]/g
    : /[\x00-\x1f\x7f-\x9f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\u2800\u3164\ufeff\uffa0]/g;
  // 자리를 차지하지 않는 글자 꾸밈 표시(결합 기호 전부)·서식 문자 전부도 지움 (⚠️ 처럼 그림 문자에 붙는 변형 선택자 FE0F 만 남김)
  return String(s).replace(re, '?').replace(/(?!\ufe0f)[\p{M}\p{Cf}]/gu, '?');
}

/**
 * GitHub compare/<커밋>...main 의 결과로 그 커밋이 main 의 기록에 들어 있는지.
 * status 는 "main 이 그 커밋보다 어떤가": identical(같음)·ahead(main 이 그 커밋을 포함하고 더 나아감)만 통과.
 * behind(그 커밋이 main 에 없는 더 새 커밋)·diverged(갈라짐)는 거부
 */
export function commitInMain(cmp) {
  return !!cmp && (cmp.status === 'identical' || cmp.status === 'ahead') && cmp.behind_by === 0;
}

/**
 * 터미널에서 cols 칸까지만. 넓게 그려질 수 있는 글자(U+1100 이상: 한글·한자·그림 문자·기호 등)는 모두 2칸으로 셈 — 넉넉하게 잡아
 * 긴 글자로 줄을 넘겨 가짜 줄처럼 보이게 하지 못하게. 잘랐으면 끝에 … (이것도 2칸으로 셈)
 */
export function cutWidth(s, cols) {
  const chars = [...String(s)];
  const wide = (ch) => ch.codePointAt(0) >= 0x1100;
  const total = chars.reduce((w, ch) => w + (wide(ch) ? 2 : 1), 0);
  if (total <= cols) return chars.join('');
  let w = 0, out = '';
  for (const ch of chars) {
    w += wide(ch) ? 2 : 1;
    if (w > cols - 2) break;
    out += ch;
  }
  return out + '…';
}

/** update.json 모양 확인: 사이트(site/src/release.js 의 checkManifest)가 받아 줄 모양인지 (서명하기 전에, 오래 걸리는 확인보다 먼저) */
export function manifestShape(m) {
  const hex64 = /^[0-9a-f]{64}$/;
  if (!m || typeof m !== 'object') return '형식이 올바르지 않습니다.';
  if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) return '버전 형식이 올바르지 않습니다.';
  if (!/^[0-9a-f]{40}$/.test(m.commit || '')) return '커밋 정보가 올바르지 않습니다.';
  if (!m.worker || !hex64.test(m.worker.sha256 || '') || m.worker.file !== 'worker.js') return '서버 코드 정보가 올바르지 않습니다.';
  if (!Array.isArray(m.assets) || !m.assets.length) return '파일 목록이 비어 있습니다.';
  for (const a of m.assets) {
    if (!a || typeof a.path !== 'string' || !/^\/[\w./@-]+$/.test(a.path) || a.path.includes('..') || !hex64.test(a.sha256 || '') || !(a.size >= 0)
      || (a.cf !== undefined && !/^[0-9a-f]{32}$/.test(a.cf))) {
      return '파일 목록에 올바르지 않은 항목이 있습니다.';
    }
  }
  if (new Set(m.assets.map((a) => a.path)).size !== m.assets.length) return '파일 목록에 같은 파일이 두 번 들어 있습니다.';
  return '';
}

/**
 * 커밋에서 이 PC 가 다시 만든 결과와 update.json(manifest)이 모두 같은지. 다르면 그 이유, 같으면 ''
 *  worker: 다시 묶은 서버 코드의 지문 / files: Map(경로 → { size, sha, cf }) / headers: _headers 내용 / compat: 호환 날짜 / versionJs: src/version.js 내용
 */
export function compareBuild({ manifest, worker, files, headers, compat, versionJs }) {
  if (worker !== manifest.worker?.sha256) return `서버 코드가 다릅니다.\n  update.json: ${manifest.worker?.sha256}\n  이 PC 에서 만든 것: ${worker}`;
  const assets = Array.isArray(manifest.assets) ? manifest.assets : [];
  // 경로 집합이 정확히 같은지도 확인 (같은 파일을 두 번 적고 다른 파일을 빼서 개수만 맞춘 목록을 거부)
  const listed = new Set(assets.map((a) => a.path));
  if (listed.size !== assets.length) return '정적 파일 목록에 같은 파일이 두 번 들어 있습니다.';
  // Cloudflare 구분값(cf)은 적혀 있을 때만 비교 (구분값이 없는 예전 update.json). 단 일부 파일에만 있는 목록은 받지 않음 (전부 있거나 전부 없거나)
  const withCf = assets.filter((a) => a.cf !== undefined).length;
  if (withCf && withCf !== assets.length) return 'Cloudflare 구분값(cf)이 일부 파일에만 적혀 있습니다.';
  const bad = assets.filter((a) => { const f = files.get(a.path); return !f || f.sha !== a.sha256 || f.size !== a.size || (a.cf !== undefined && f.cf !== a.cf); }).map((a) => a.path);
  const extra = [...files.keys()].filter((p) => !listed.has(p));
  if (bad.length || extra.length || files.size !== listed.size) return `정적 파일 목록이 커밋의 파일과 다릅니다. ${[...bad, ...extra].slice(0, 5).join(', ')}`;
  if (headers !== (manifest.headers || '')) return '캐시 규칙(_headers)이 커밋의 파일과 다릅니다.';
  if (compat !== manifest.compatibility_date) return '호환 날짜가 커밋의 wrangler.toml 과 다릅니다.';
  // (줄 맨 앞부터 + 그런 줄이 정확히 하나일 때만: 주석·여러 줄 글자 속에 줄 맨 앞부터 적은 가짜 값에 속지 않게)
  const vers = [...String(versionJs).matchAll(/^export const VERSION\b.*$/gm)];
  const ver = vers.length === 1 ? (/^export const VERSION = '([^']+)';$/.exec(vers[0][0]) || [])[1] : undefined;
  if (ver !== manifest.version) return `커밋의 version.js(${ver})와 update.json 의 버전(${manifest.version})이 다릅니다.`;
  return '';
}

/**
 * site/public/.assetsignore 읽기: 줄마다 이름 하나(# 은 설명). wrangler 는 이 파일을 .gitignore 처럼 읽으므로, 그와 결과가 같아지는 것만 받음:
 *  - 패턴(* ? [ ] ! / \)이나 줄 앞 공백(gitignore 에서는 이름의 일부)이 있으면 거부
 *  - 이름이 같은 것은 파일이든 폴더든(그 안까지) 뺌 — listAssets
 * @returns {{ names: Set<string>, bad: string[] }}
 */
export function assetIgnore(text) {
  // (메모장 등이 맨 앞에 붙이는 보이지 않는 표시(BOM)는 뗌: wrangler 도 뗌)
  const lines = String(text).replace(/^\ufeff/, '').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l && !l.startsWith('#'));
  return { names: new Set(lines), bad: lines.filter((l) => /[*?[\]!/\\]/.test(l) || /^\s/.test(l)) };
}

/**
 * 정적 파일로 올릴 파일 목록 (build-manifest·sign-release 가 같이 씀 → 두 쪽이 늘 같은 규칙)
 * names 에 든 이름은 파일·폴더 모두 빼고(폴더면 그 안 전부), 맨 위의 _headers·_redirects·.assetsignore 는 wrangler 가 설정 파일로 따로 읽어
 * 늘 빼므로(.assetsignore 에 안 적혀 있어도) 여기서도 뺌. 이름은 wrangler 처럼 대소문자를 가리지 않고 비교
 */
const ALWAYS_SKIP = ['_headers', '_redirects', '.assetsignore'];
export function listAssets(pub, names) {
  const low = new Set([...names].map((n) => n.toLowerCase()));
  const walk = (d, top) => readdirSync(d).flatMap((n) => {
    if (low.has(n.toLowerCase()) || (top && ALWAYS_SKIP.includes(n.toLowerCase()))) return [];
    const p = join(d, n);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) reject(`site/public 안에 바로가기(심볼릭 링크)가 있습니다: ${relative(pub, p)}`); // (wrangler 는 따라가지만 이 도구는 다루지 않음)
    return st.isDirectory() ? walk(p, false) : [p];
  });
  return walk(pub, true);
}

/**
 * Cloudflare 정적 파일 구분값에 넣는 확장자: wrangler 와 같은 방식(path.extname 에서 점을 뗀 것).
 * 이름이 점으로 시작하고 다른 점이 없는 파일(.nojekyll 등)은 확장자가 없는 것으로 봄
 */
export function assetExt(path) {
  const base = String(path).split('/').pop() || '';
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i + 1) : '';
}

/** 서명 도구가 아는 선택지 (잘못 친 선택지를 조용히 넘기지 않게) */
const SIGN_FLAGS = ['--no-rebuild', '--skip-worker-hash', '--check-only', '--allow-old-commit'];
export const unknownFlags = (args) => args.filter((a) => a.startsWith('-') && !SIGN_FLAGS.includes(a));
