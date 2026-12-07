// 서명 도구(sign-release.mjs)가 커밋을 다시 묶기 전에 쓰는 검사 (따로 떼어 둔 것은 자동 시험에서 확인하려고)
// 서명 열쇠가 있는 PC 에서 커밋 안의 내용이 명령으로 실행되지 않게:
//   - 다른 설정 파일(wrangler.json·.jsonc — wrangler 가 .toml 보다 먼저 읽음), 환경 변수 파일(.env·.dev.vars)이 있으면 거부
//   - 커밋의 wrangler.toml 은 그대로 쓰지 않음: 시작 파일(main)·호환 날짜만 정해 둔 모양으로 읽어, 최소 설정 파일을 새로 만듦
//     → 묶기 전에 명령을 실행하는 설정(build)이 어떤 모양(따옴표·점 이름 등)으로 들어 있어도 쓰이지 않음.
//       커밋의 설정에 묶음 결과를 바꾸는 다른 값이 있으면 지문이 달라져 서명하지 않으므로 안전한 쪽으로 멈춤
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const BUILD_CONFIG = '.sign-wrangler.toml';

/** 검사하고 최소 설정 파일(site 폴더 안)을 만든 뒤 그 파일 이름을 돌려줌. 거부할 때는 이유를 담은 Error */
export function prepareBuildConfig(top, site) {
  for (const d of [site, top]) {
    for (const n of readdirSync(d)) {
      if (/^wrangler\.jsonc?$/i.test(n)) throw new Error(`커밋에 ${n} 파일이 있습니다.`);
      if (d === site && /^\.(env|dev\.vars)/i.test(n)) throw new Error(`커밋에 ${n} 파일이 있습니다.`);
    }
  }
  const toml = readFileSync(join(site, 'wrangler.toml'), 'utf8');
  const main = (/^main\s*=\s*"([^"]+)"/m.exec(toml) || [])[1] || '';
  const compat = (/^compatibility_date\s*=\s*"([^"]+)"/m.exec(toml) || [])[1] || '';
  if (!/^src\/[\w-]+(\/[\w-]+)*\.js$/.test(main)) throw new Error(`커밋의 wrangler.toml 의 시작 파일(main = "${main}")이 예상한 모양이 아닙니다.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(compat)) throw new Error('커밋의 wrangler.toml 의 호환 날짜가 예상한 모양이 아닙니다.');
  writeFileSync(join(site, BUILD_CONFIG), `name = "site"\nmain = "${main}"\ncompatibility_date = "${compat}"\n\n[assets]\ndirectory = "./public"\n`);
  return BUILD_CONFIG;
}
