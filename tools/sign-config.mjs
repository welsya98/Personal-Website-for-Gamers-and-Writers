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
import { join } from 'node:path';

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
  // 자리를 차지하지 않는 글자 꾸밈 표시(결합 기호·태그 문자 등)도 지움 (⚠️ 처럼 그림 문자에 붙는 변형 선택자는 남김)
  return String(s).replace(re, '?').replace(/[\u0300-\u036f\u180b-\u180f\u206a-\u206f\ufff9-\ufffb\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu, '?');
}

/**
 * GitHub compare/<커밋>...main 의 결과로 그 커밋이 main 의 기록에 들어 있는지.
 * status 는 "main 이 그 커밋보다 어떤가": identical(같음)·ahead(main 이 그 커밋을 포함하고 더 나아감)만 통과.
 * behind(그 커밋이 main 에 없는 더 새 커밋)·diverged(갈라짐)는 거부
 */
export function commitInMain(cmp) {
  return !!cmp && (cmp.status === 'identical' || cmp.status === 'ahead') && cmp.behind_by === 0;
}
