// 릴리스 서명하기 (배포자 PC 에서, 릴리스마다)
// 사용: node tools/sign-release.mjs <update.json 경로> [비밀 열쇠 경로]
//   비밀 열쇠 기본 경로: 내 사용자 폴더의 site-release-key.pem
// 결과: update.json 옆에 update.json.sig 파일이 생김 → GitHub 의 초안 릴리스에 올리면 됨
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const manifestPath = process.argv[2];
if (!manifestPath) {
  console.error('사용법: node tools/sign-release.mjs <update.json 경로> [비밀 열쇠 경로]');
  process.exit(1);
}
const keyPath = resolve(process.argv[3] || join(homedir(), 'site-release-key.pem'));
const data = readFileSync(resolve(manifestPath));
let manifest;
try { manifest = JSON.parse(data.toString('utf8')); } catch { console.error('update.json 을 읽지 못했습니다. 릴리스에서 받은 파일이 맞는지 확인하세요.'); process.exit(1); }
const privateKey = createPrivateKey(readFileSync(keyPath));
const sig = sign(null, data, privateKey);
if (!verify(null, data, createPublicKey(privateKey), sig)) { console.error('서명 확인에 실패했습니다.'); process.exit(1); }
const out = resolve(manifestPath) + '.sig';
writeFileSync(out, sig.toString('base64') + '\n');
const pub = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(-32);
console.log(`버전 ${manifest.version} (커밋 ${String(manifest.commit).slice(0, 7)}) 에 서명했습니다: ${out}`);
console.log(`이 서명을 확인할 공개 열쇠: ${Buffer.from(pub).toString('base64')}`);
console.log('site/src/version.js 의 RELEASE_PUBLIC_KEY 와 같은지 확인하세요.');
