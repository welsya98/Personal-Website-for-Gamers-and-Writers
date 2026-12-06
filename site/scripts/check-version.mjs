// 배포 전 확인 (wrangler.toml 의 [build] 가 `npx wrangler deploy` 때마다 실행)
// 원버튼 업데이트를 하면 Cloudflare 의 사이트만 새 버전이 되고, 내 PC 의 이 폴더는 예전 파일 그대로 남음.
// 그 상태로 `npx wrangler deploy` 를 하면 사이트가 예전 버전으로 돌아가므로, 사이트(DB 에 적힌 code_version)가
// 이 폴더보다 새 버전이면 배포를 멈춤. 확인할 수 없을 때(처음 설치 전·인터넷 문제 등)는 그냥 지나감.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { compareVersions } from '../src/release.js';

const cmd = process.env.WRANGLER_COMMAND || '';
// 내 PC 에서 미리 보기(wrangler dev)와 자동 시험(CI)에서는 확인하지 않음.
// SKIP_VERSION_CHECK=1 : 일부러 예전 버전으로 되돌려 배포해야 할 때만 쓰는 비상 스위치 (예: PowerShell 에서 $env:SKIP_VERSION_CHECK=1)
if (cmd === 'dev' || process.env.CI || process.env.SKIP_VERSION_CHECK) process.exit(0);

const local = (/VERSION = '([^']+)'/.exec(readFileSync(new URL('../src/version.js', import.meta.url), 'utf8')) || [])[1];
let remote = '';
try {
  const out = execSync(`npx wrangler d1 execute DB --remote --json --command "SELECT v FROM settings WHERE k = 'code_version'"`, {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  const j = JSON.parse(out);
  remote = (j && j[0] && j[0].results && j[0].results[0] && j[0].results[0].v) || '';
} catch {
  console.log('사이트 버전을 확인하지 못해 그대로 진행합니다. (처음 설치라면 정상입니다)');
  process.exit(0);
}
if (local && remote && compareVersions(remote, local) > 0) {
  console.error(`
배포를 멈췄습니다: Cloudflare 의 사이트는 ${remote} 인데, 이 폴더의 파일은 ${local} 입니다.
이대로 배포하면 사이트가 예전 버전(${local})으로 돌아갑니다.

  1. 최신 릴리스(https://github.com/welsya98/Personal-Website-for-Gamers-and-Writers/releases/latest)에서
     Source code (zip) 를 받아, 이 폴더의 파일을 wrangler.toml 만 빼고 모두 덮어쓰세요.
  2. npm install 을 한 번 실행한 뒤, 다시 npx wrangler deploy 를 실행하세요.
`);
  process.exit(1);
}
console.log(`사이트 버전 확인: 사이트 ${remote || '(기록 없음)'} / 이 폴더 ${local}`);
