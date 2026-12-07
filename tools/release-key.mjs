// 릴리스 서명 열쇠 만들기 (배포자 PC 에서 처음 한 번만)
// 사용: node tools/release-key.mjs [비밀 열쇠를 저장할 경로]
//   기본 경로: 내 사용자 폴더의 site-release-key.pem
// 만들어진 "비밀 열쇠" 파일은 절대 GitHub 에 올리거나 남에게 주지 마세요. 잃어버리면 새로 만들고, 사이트의 공개 열쇠도 바꿔야 합니다.
// 화면에 나오는 "공개 열쇠"는 site/src/version.js 의 RELEASE_PUBLIC_KEY 에 넣습니다 (공개해도 괜찮음).
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const out = resolve(process.argv[2] || join(homedir(), 'site-release-key.pem'));
if (existsSync(out)) {
  console.error(`이미 열쇠 파일이 있습니다: ${out}\n덮어쓰면 예전 열쇠로 서명한 릴리스를 확인할 수 없게 됩니다. 정말 새로 만들려면 다른 경로를 지정하세요.`);
  process.exit(1);
}
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
writeFileSync(out, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' }); // wx: 확인한 뒤 그사이 생긴 파일도 덮어쓰지 않음
const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32); // Ed25519 공개 열쇠 32바이트
console.log(`비밀 열쇠를 저장했습니다: ${out}`);
console.log('이 파일은 백업해 두고, 절대 GitHub 에 올리거나 남에게 주지 마세요.\n');
console.log('공개 열쇠 (site/src/version.js 의 RELEASE_PUBLIC_KEY 에 넣을 값):');
console.log(Buffer.from(raw).toString('base64'));
